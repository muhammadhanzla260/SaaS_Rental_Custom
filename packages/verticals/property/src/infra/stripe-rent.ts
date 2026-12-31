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
import { processorEventSchema, takebackEventSchema, type ProcessorEvent, type RentProcessor, type TakebackEvent } from './processor';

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

const OWNER = 'owner_money';
export type OwnerMoneyMeta = { app: typeof OWNER; tenantId: string; ref: string; contributionId: string; amountMinor: string };
/** The same for money an owner was asked to add. */
export const ownerMoneyMetadata = (m: { tenantId: string; ref: string; contributionId: string; amountMinor: number }): OwnerMoneyMeta => ({
  app: OWNER, tenantId: m.tenantId, ref: m.ref, contributionId: m.contributionId, amountMinor: String(m.amountMinor),
});

const FEE = 'application_fee';
export type ApplicationFeeMeta = { app: typeof FEE; tenantId: string; ref: string; applicationId: string; amountMinor: string };
/** The same for an application fee. */
export const applicationFeeMetadata = (m: { tenantId: string; ref: string; applicationId: string; amountMinor: number }): ApplicationFeeMeta => ({
  app: FEE, tenantId: m.tenantId, ref: m.ref, applicationId: m.applicationId, amountMinor: String(m.amountMinor),
});

type Method = 'ach' | 'card';
/** How a PaymentIntent was paid, when Stripe has told us (the payment method is expanded). */
const methodOfIntent = (pi: Stripe.PaymentIntent): Method | null => {
  const t = typeof pi.payment_method === 'object' && pi.payment_method ? pi.payment_method.type : null;
  return t === 'card' ? 'card' : t === 'us_bank_account' ? 'ach' : null;
};

/** Stripe must hold exactly what we asked for, in dollars; anything else is not "paid". */
function amountProblem(pi: Stripe.PaymentIntent): string | null {
  const m = pi.metadata as { amountMinor?: string; feeMinor?: string };
  const want = Number(m.amountMinor) + Number(m.feeMinor ?? 0);
  if (pi.currency && pi.currency !== 'usd') return `paid in ${pi.currency.toUpperCase()}, not dollars`;
  if (typeof pi.amount_received === 'number' && pi.amount_received !== want) return `Stripe received ${(pi.amount_received * 0.01).toFixed(2)} but ${(want * 0.01).toFixed(2)} was asked for`;
  return null;
}

function fromIntent(pi: Stripe.PaymentIntent, tenantId: string, type: ProcessorEvent['type'], returnCode?: string, method?: Method): ProcessorEvent | null {
  const m = pi.metadata as Partial<Omit<RentMeta, 'app'> & Omit<OwnerMoneyMeta, 'app'> & Omit<ApplicationFeeMeta, 'app'>> & { app?: string };
  const about = m.app === RENT && m.leaseId ? { leaseId: m.leaseId } : m.app === OWNER && m.contributionId ? { contributionId: m.contributionId }
    : m.app === FEE && m.applicationId ? { applicationId: m.applicationId } : null;
  if (!about || !m.ref || !m.amountMinor) return null;
  // Signed by this workspace's own secret already; the id check stops a payment for one workspace
  // being replayed into another that happens to share a Stripe account.
  if (m.tenantId !== tenantId) return null;
  return processorEventSchema.parse({
    type, ref: m.ref, ...about, amountMinor: Number(m.amountMinor), currency: 'USD', method: method ?? methodOfIntent(pi) ?? 'ach',
    ...(returnCode ? { returnCode: returnCode.slice(0, 20) } : {}),
    ...(type === 'payment.settled' && amountProblem(pi) ? { mismatch: amountProblem(pi)! } : {}),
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

const REFUND_STATUS: Record<string, 'pending' | 'done' | 'failed'> = { succeeded: 'done', failed: 'failed', canceled: 'failed' };
/** Is this payment one of ours, for this workspace? Others on the same Stripe account are left alone. */
const ours = (pi: Stripe.PaymentIntent, tenantId: string) => [RENT, OWNER, FEE].includes(pi.metadata?.app ?? '') && pi.metadata?.tenantId === tenantId;

export function refundEvent(r: Stripe.Refund, pi: Stripe.PaymentIntent, tenantId: string): TakebackEvent | null {
  if (!ours(pi, tenantId)) return null;
  const reason = r.failure_reason ?? r.reason ?? undefined;
  return takebackEventSchema.parse({
    takeback: 'refund', ref: r.id, intent: pi.id, amountMinor: r.amount, status: REFUND_STATUS[r.status ?? ''] ?? 'pending',
    ...(reason ? { reason: reason.replaceAll('_', ' ') } : {}), ...(/^[0-9a-f-]{36}$/.test(r.metadata?.refundId ?? '') ? { refundId: r.metadata!.refundId } : {}),
  });
}

/**
 * A chargeback. For a bank debit it is the bank returning the money: final, handled as a returned payment.
 * For a card it can be answered and won; the "warning" statuses are questions that take no money.
 */
export function disputeEvent(d: Stripe.Dispute, pi: Stripe.PaymentIntent, tenantId: string): ProcessorEvent | TakebackEvent | null {
  if (methodOfIntent(pi) !== 'card') return fromIntent(pi, tenantId, 'payment.returned', d.reason);
  if (!ours(pi, tenantId)) return null;
  const due = d.evidence_details?.due_by;
  const status = d.status === 'won' || d.status === 'warning_closed' ? 'won' : d.status === 'lost' ? 'lost' : d.status?.startsWith('warning') ? 'warning' : 'open';
  return takebackEventSchema.parse({
    takeback: 'dispute', ref: d.id, intent: pi.id, amountMinor: d.amount, status, ...(d.reason ? { reason: d.reason.replaceAll('_', ' ') } : {}),
    ...(due ? { dueBy: new Date(due * 1000).toISOString() } : {}),
  });
}

/**
 * The webhook reader. Stripe's own library checks the signature (and that the event is recent) with the
 * business's signing secret. Events that are not about rent come back as null and are acknowledged.
 */
export function stripeProcessor(keys: StripeKeys, tenantId: string): RentProcessor {
  return {
    id: 'stripe',
    async readWebhook(body, signature) {
      // No signing secret (test keys on a local computer): nothing can be trusted, so nothing is read.
      if (!keys.webhookSecret) throw new OrgError('Bad signature.', 'forbidden');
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
        case 'refund.created':
        case 'refund.updated':
        case 'refund.failed': {
          const r = event.data.object;
          const id = typeof r.payment_intent === 'string' ? r.payment_intent : r.payment_intent?.id;
          return id ? refundEvent(r, await stripeFor(keys).paymentIntents.retrieve(id), tenantId) : null;
        }
        case 'charge.dispute.updated':
        case 'charge.dispute.closed':
        case 'charge.dispute.created': {
          // A bank can return an ACH debit after Stripe reported it paid: Stripe then opens a dispute.
          const d = event.data.object;
          const id = typeof d.payment_intent === 'string' ? d.payment_intent : d.payment_intent?.id;
          if (!id) return null;
          const full = await stripeFor(keys).paymentIntents.retrieve(id, { expand: ['payment_method'] });
          return disputeEvent(d, full, tenantId);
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
  methods: ('us_bank_account' | 'card')[]; customerId: string; totalMinor: number; meta: RentMeta | OwnerMoneyMeta | ApplicationFeeMeta; description: string; idempotencyKey: string;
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

/** Stripe cannot reach this computer from outside. */
export const isLocalUrl = (url: string) => ['localhost', '127.0.0.1', '0.0.0.0', '[::1]'].includes(new URL(url).hostname);

/** The events Rent Hatch needs from Stripe. */
export const RENT_EVENTS = ['payment_intent.processing', 'payment_intent.succeeded', 'payment_intent.payment_failed', 'charge.dispute.created', 'charge.dispute.updated', 'charge.dispute.closed', 'refund.created', 'refund.updated', 'refund.failed'] as const;

/**
 * Ask Stripe to send those events to this workspace's address, and return the signing secret Stripe
 * makes for it (Stripe shows it only now). The business never sees or types it.
 */
export async function createRentWebhook(keys: Pick<StripeKeys, 'secretKey'>, url: string, tenantId: string) {
  if (!url.startsWith('https://') || isLocalUrl(url)) {
    throw new OrgError('Stripe can only send payment news to a public https address, and this app is not on one yet (it is running on a local computer). Put the app on its real web address first, or use test keys on this computer.', 'invalid');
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

/** Close a payment nobody finished, so an old tab can no longer pay it. Throws when Stripe says it is too late. */
export const cancelIntent = (keys: StripeKeys, id: string) => stripeFor(keys).paymentIntents.cancel(id);

/** Back to the card or bank that paid. The same key always means the same refund. */
export async function createRefund(keys: StripeKeys, r: { intent: string; amountMinor: number; refundId: string; tenantId: string }) {
  const x = await stripeFor(keys).refunds.create({ payment_intent: r.intent, amount: r.amountMinor, reason: 'requested_by_customer', metadata: { refundId: r.refundId, tenantId: r.tenantId } }, { idempotencyKey: `refund:${r.refundId}` });
  return { id: x.id, status: REFUND_STATUS[x.status ?? ''] ?? 'pending' as const, reason: x.failure_reason ?? undefined };
}
/** Did that refund reach Stripe after all? Asked before trying again. */
export async function findRefund(keys: StripeKeys, intent: string, refundId: string) {
  const x = (await stripeFor(keys).refunds.list({ payment_intent: intent, limit: 100 })).data.find((r) => r.metadata?.refundId === refundId);
  return x ? { id: x.id, status: REFUND_STATUS[x.status ?? ''] ?? 'pending' as const, reason: x.failure_reason ?? undefined } : null;
}
/** Stripe answered "no" (as opposed to no answer, or "try later"). */
export function isFinalRefusal(e: unknown) {
  const code = (e as { statusCode?: number }).statusCode;
  return typeof code === 'number' && code >= 400 && code < 500 && code !== 409 && code !== 429;
}

/** Refunds (30 days) and chargebacks (150 days) on this workspace's payments whose state is news to us. */
export async function recentTakebacks(keys: StripeKeys, tenantId: string, known: Map<string, string>): Promise<(ProcessorEvent | TakebackEvent)[]> {
  const s = stripeFor(keys);
  const since = (days: number) => ({ gte: Math.floor(Date.now() / 1000) - days * 86_400 });
  const all = async <T extends { id: string }>(page: (after?: string) => Promise<{ data: T[]; has_more: boolean }>) => {
    const out: T[] = [];
    for (let after: string | undefined, i = 0; i < 20; i++) {
      const p = await page(after);
      out.push(...p.data);
      if (!p.has_more || !p.data.length) break;
      after = p.data.at(-1)!.id;
    }
    return out;
  };
  const refunds = await all((after) => s.refunds.list({ created: since(30), limit: 100, expand: ['data.payment_intent'], ...(after ? { starting_after: after } : {}) }));
  const disputes = await all((after) => s.disputes.list({ created: since(150), limit: 100, expand: ['data.payment_intent', 'data.payment_intent.payment_method'], ...(after ? { starting_after: after } : {}) }));
  const events = [
    ...refunds.map((r) => (r.payment_intent && typeof r.payment_intent === 'object' ? refundEvent(r, r.payment_intent, tenantId) : null)),
    ...disputes.map((d) => (d.payment_intent && typeof d.payment_intent === 'object' ? disputeEvent(d, d.payment_intent, tenantId) : null)),
  ];
  return events.filter((e): e is ProcessorEvent | TakebackEvent => !!e && !('takeback' in e && known.get(e.ref) === e.status));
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
