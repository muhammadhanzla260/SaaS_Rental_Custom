/**
 * Stripe as the rent processor: bank transfer (ACH debit) only. This file talks to Stripe and turns
 * what Stripe says into our own payment events; it never touches the ledger (processor.ts does that).
 *
 * The keys are the business's own, sealed in property.connections. A tenant's bank details go from the
 * tenant's browser straight to Stripe (Financial Connections inside the Payment Element): we only ever
 * see Stripe's ids, the bank name and the last 4 digits.
 *
 * Money rule (docs/property/money-flow.md): the tenant is charged payment + fee, the trust account is
 * credited the payment only, and the fee belongs to the processor. Every PaymentIntent therefore
 * carries the payment amount in its metadata and events are built from that, never from the total.
 */
import Stripe from 'stripe';
import { OrgError } from '@rental/platform';
import { processorEventSchema, type ProcessorEvent, type RentProcessor } from './processor';

export type StripeKeys = { secretKey: string; publishableKey: string; webhookSecret: string; mode: 'sandbox' | 'live' };

const clients = new Map<string, Stripe>();
let factory = (secret: string): Stripe => new Stripe(secret, { maxNetworkRetries: 2, timeout: 20_000, appInfo: { name: 'Rent Hatch' } });
/** Tests swap the Stripe client for a fake. */
export function setStripeFactory(f: ((secret: string) => Stripe) | null) {
  clients.clear();
  factory = f ?? ((secret) => new Stripe(secret, { maxNetworkRetries: 2, timeout: 20_000, appInfo: { name: 'Rent Hatch' } }));
}
export function stripeFor(keys: Pick<StripeKeys, 'secretKey'>): Stripe {
  let c = clients.get(keys.secretKey);
  if (!c) { c = factory(keys.secretKey); clients.set(keys.secretKey, c); }
  return c;
}

/** A test key must be a test key and a live key a live key: a mix-up would move real money by mistake. */
export function checkKeyShape(k: Pick<StripeKeys, 'secretKey' | 'publishableKey' | 'webhookSecret' | 'mode'>, opts: { needWebhook?: boolean } = {}) {
  const want = k.mode === 'live' ? 'live' : 'test';
  if (!new RegExp(`^sk_${want}_[A-Za-z0-9]+$`).test(k.secretKey)) throw new OrgError(`The secret key must start with sk_${want}_ (${k.mode === 'live' ? 'live' : 'testing'} keys).`, 'invalid');
  if (!new RegExp(`^pk_${want}_[A-Za-z0-9]+$`).test(k.publishableKey)) throw new OrgError(`The publishable key must start with pk_${want}_.`, 'invalid');
  // A business saves only its two keys; Rent Hatch creates the webhook itself and keeps the signing secret it is given.
  if ((opts.needWebhook || k.webhookSecret) && !/^whsec_[A-Za-z0-9]+$/.test(k.webhookSecret)) throw new OrgError('The webhook signing secret must start with whsec_.', 'invalid');
}

/** Ask Stripe if the secret key works. Returns the account's display name. */
export async function verifyStripeKeys(k: StripeKeys): Promise<{ account: string }> {
  checkKeyShape(k);
  try {
    const a = await stripeFor(k).accounts.retrieveCurrent();
    return { account: a.settings?.dashboard?.display_name ?? a.business_profile?.name ?? a.id };
  } catch (e) {
    throw new OrgError(`Stripe did not accept that secret key${e instanceof Error && e.message ? `: ${e.message}` : '.'}`, 'invalid');
  }
}

// --- reading what Stripe tells us -----------------------------------------------------------------

const RENT = 'rent';
export type RentMeta = { app: typeof RENT; tenantId: string; ref: string; leaseId: string; amountMinor: string; feeMinor: string };

/** What every rent PaymentIntent carries so a webhook can find its way home. */
export const rentMetadata = (m: { tenantId: string; ref: string; leaseId: string; amountMinor: number; feeMinor: number }): RentMeta => ({
  app: RENT, tenantId: m.tenantId, ref: m.ref, leaseId: m.leaseId, amountMinor: String(m.amountMinor), feeMinor: String(m.feeMinor),
});

type Method = 'ach' | 'card';
/** How a PaymentIntent was paid, when Stripe has told us (the payment method is expanded). */
const methodOfIntent = (pi: Stripe.PaymentIntent): Method | null => {
  const t = typeof pi.payment_method === 'object' && pi.payment_method ? pi.payment_method.type : null;
  return t === 'card' ? 'card' : t === 'us_bank_account' ? 'ach' : null;
};

function fromIntent(pi: Stripe.PaymentIntent, tenantId: string, type: ProcessorEvent['type'], returnCode?: string, method?: Method): ProcessorEvent | null {
  const m = pi.metadata as Partial<RentMeta>;
  if (m.app !== RENT || !m.ref || !m.leaseId || !m.amountMinor) return null;
  // Signed by this workspace's own secret already; the id check stops a payment for one workspace
  // being replayed into another that happens to share a Stripe account.
  if (m.tenantId !== tenantId) return null;
  return processorEventSchema.parse({
    type, ref: m.ref, leaseId: m.leaseId, amountMinor: Number(m.amountMinor), currency: 'USD', method: method ?? methodOfIntent(pi) ?? 'ach',
    ...(returnCode ? { returnCode: returnCode.slice(0, 20) } : {}),
  });
}

/**
 * The payment's state at Stripe as one of our events. Used for webhooks and for "what happened to my
 * payment?" when a tenant comes back to the page before the webhook has arrived.
 */
export function intentEvent(pi: Stripe.PaymentIntent, tenantId: string, method?: Method): ProcessorEvent | null {
  switch (pi.status) {
    case 'processing': return fromIntent(pi, tenantId, 'payment.pending', undefined, method);
    case 'succeeded': return fromIntent(pi, tenantId, 'payment.settled', undefined, method);
    case 'requires_payment_method':
      // Refused (or the tenant never finished). A refused bank debit is a bounce; a declined card is only
      // a failed attempt: no money moved, so no returned-payment fee and no lock-out (QA F-61).
      return pi.last_payment_error ? fromIntent(pi, tenantId, (method ?? methodOfIntent(pi)) === 'card' || pi.last_payment_error.type === 'card_error' ? 'payment.failed' : 'payment.returned', pi.last_payment_error.decline_code ?? pi.last_payment_error.code ?? 'failed', method) : null;
    default: return null;
  }
}

/**
 * The webhook reader. Stripe's own library checks the signature (and that the event is recent) with the
 * business's signing secret. Events that are not about rent come back as null and are acknowledged.
 */
export function stripeProcessor(keys: StripeKeys, tenantId: string): RentProcessor {
  return {
    id: 'stripe',
    async readWebhook(body, signature) {
      let event: Stripe.Event;
      try {
        event = stripeFor(keys).webhooks.constructEvent(body, signature, keys.webhookSecret, 300);
      } catch {
        throw new OrgError('Bad signature.', 'forbidden');
      }
      switch (event.type) {
        case 'payment_intent.processing':
        case 'payment_intent.succeeded':
        case 'payment_intent.payment_failed': {
          // The event carries only the payment method's id: ask Stripe which kind it was (a failed call makes Stripe send the event again).
          const pi = event.data.object;
          const full = await stripeFor(keys).paymentIntents.retrieve(pi.id, { expand: ['payment_method'] });
          return intentEvent(pi, tenantId, methodOfIntent(full) ?? undefined);
        }
        case 'charge.dispute.created': {
          // A bank can return an ACH debit after Stripe reported it paid: Stripe then opens a dispute.
          const d = event.data.object;
          const id = typeof d.payment_intent === 'string' ? d.payment_intent : d.payment_intent?.id;
          if (!id) return null;
          const full = await stripeFor(keys).paymentIntents.retrieve(id, { expand: ['payment_method'] });
          return fromIntent(full, tenantId, 'payment.returned', d.reason);
        }
        default: return null;
      }
    },
  };
}

// --- calls out --------------------------------------------------------------------------------------

const bankOptions = { us_bank_account: { financial_connections: { permissions: ['payment_method' as const] }, verification_method: 'instant' as const } };

export async function ensureCustomerAt(keys: StripeKeys, who: { name: string; email: string | null; key: string }): Promise<string> {
  const c = await stripeFor(keys).customers.create({ name: who.name, email: who.email ?? undefined, metadata: { rent_hatch: who.key } }, { idempotencyKey: `cust:${who.key}` });
  return c.id;
}

/** One ACH debit of payment + fee. `paymentMethod` + `offSession` is autopay; without them the tenant confirms in the browser. */
export async function createRentIntent(keys: StripeKeys, p: {
  /** What the tenant may pay with at this checkout. Autopay is bank transfer only. */
  methods: ('us_bank_account' | 'card')[]; customerId: string; totalMinor: number; meta: RentMeta; description: string; idempotencyKey: string;
  autopay?: { paymentMethod: string };
}) {
  const pi = await stripeFor(keys).paymentIntents.create({
    amount: p.totalMinor, currency: 'usd', customer: p.customerId, description: p.description, metadata: p.meta,
    allowed_payment_method_types: p.methods,
    ...(p.methods.includes('us_bank_account') ? { payment_method_options: bankOptions } : {}),
    ...(p.autopay ? { payment_method: p.autopay.paymentMethod, off_session: true, confirm: true } : {}),
  }, { idempotencyKey: p.idempotencyKey });
  return pi;
}

/** The events Rent Hatch needs from Stripe. */
export const RENT_EVENTS = ['payment_intent.processing', 'payment_intent.succeeded', 'payment_intent.payment_failed', 'charge.dispute.created'] as const;

/**
 * Ask Stripe to send those events to this workspace's address, and return the signing secret Stripe
 * makes for it (Stripe shows it only now). The business never sees or types it.
 */
export async function createRentWebhook(keys: Pick<StripeKeys, 'secretKey'>, url: string, tenantId: string) {
  if (!url.startsWith('https://') || ['localhost', '127.0.0.1', '0.0.0.0', '[::1]'].includes(new URL(url).hostname)) {
    throw new OrgError('Stripe can only send payment news to a public https address, and this app is not on one yet (it is running on a local computer). Put the app on its real web address first. For testing on this computer, use the test keys in the server settings instead.', 'invalid');
  }
  try {
    const w = await stripeFor(keys).webhookEndpoints.create({ url, enabled_events: [...RENT_EVENTS], description: 'Rent Hatch: rent payments', metadata: { rent_hatch: tenantId } });
    if (!w.secret) throw new Error('Stripe did not return a signing secret.');
    return { id: w.id, secret: w.secret };
  } catch (e) {
    throw new OrgError(`Stripe would not set up the connection: ${e instanceof Error && e.message ? e.message : 'unknown reason'}. Save again to retry.`, 'invalid');
  }
}

/** Remove Rent Hatch's webhook from the business's Stripe account. Best effort: never blocks removing keys. */
export async function deleteRentWebhook(keys: Pick<StripeKeys, 'secretKey'>, endpointId: string) {
  try { await stripeFor(keys).webhookEndpoints.del(endpointId); return true; } catch { return false; }
}

export const readIntent = (keys: StripeKeys, id: string) => stripeFor(keys).paymentIntents.retrieve(id, { expand: ['payment_method'] });

/** Save a bank account for autopay: the tenant confirms the Stripe mandate in the browser. */
export async function createSetupIntent(keys: StripeKeys, p: { customerId: string; meta: Record<string, string>; idempotencyKey: string }) {
  return stripeFor(keys).setupIntents.create({
    customer: p.customerId, usage: 'off_session', allowed_payment_method_types: ['us_bank_account'], payment_method_options: bankOptions, metadata: p.meta,
  }, { idempotencyKey: p.idempotencyKey });
}

/** The saved bank account as Stripe has it. Never trust what the browser says happened. */
export async function readSavedBank(keys: StripeKeys, setupIntentId: string) {
  const si = await stripeFor(keys).setupIntents.retrieve(setupIntentId, { expand: ['payment_method'] });
  const pm = typeof si.payment_method === 'object' && si.payment_method ? si.payment_method : null;
  return {
    status: si.status, customerId: typeof si.customer === 'string' ? si.customer : si.customer?.id ?? null, meta: si.metadata ?? {},
    paymentMethod: pm?.id ?? null, last4: pm?.us_bank_account?.last4 ?? null, bank: pm?.us_bank_account?.bank_name ?? null,
  };
}
