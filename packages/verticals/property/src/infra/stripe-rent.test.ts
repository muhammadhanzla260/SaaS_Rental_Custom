import Stripe from 'stripe';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { checkKeyShape, createRentWebhook, deleteRentWebhook, intentEvent, rentMetadata, setStripeFactory, stripeProcessor, type StripeKeys } from './stripe-rent';

const TENANT = '11111111-1111-4111-8111-111111111111';
const LEASE = '22222222-2222-4222-8222-222222222222';
const keys: StripeKeys = { secretKey: 'sk_test_abc123', publishableKey: 'pk_test_abc123', webhookSecret: 'whsec_testsecret', mode: 'sandbox' };
const meta = rentMetadata({ tenantId: TENANT, ref: 'tp_abc', leaseId: LEASE, amountMinor: 180_000, feeMinor: 1_440 });

const intent = (status: string, extra: Record<string, unknown> = {}) =>
  ({ id: 'pi_1', object: 'payment_intent', status, amount: 181_440, metadata: meta, last_payment_error: null, ...extra }) as unknown as Stripe.PaymentIntent;

// Signed exactly as Stripe signs, with Stripe's own helper.
const signed = (type: string, object: unknown, secret = keys.webhookSecret, at = Math.floor(Date.now() / 1000)) => {
  const body = JSON.stringify({ id: 'evt_1', object: 'event', type, created: at, data: { object } });
  const header = new Stripe('sk_test_x').webhooks.generateTestHeaderString({ payload: body, secret, timestamp: at });
  return { body, header };
};

describe('Stripe rent events', () => {
  it('turns a processing payment into "on its way", crediting the payment only, never the fee', () => {
    expect(intentEvent(intent('processing'), TENANT)).toEqual({ type: 'payment.pending', ref: 'tp_abc', leaseId: LEASE, amountMinor: 180_000, currency: 'USD', method: 'ach' });
  });
  it('turns a succeeded payment into "settled"', () => {
    expect(intentEvent(intent('succeeded'), TENANT)?.type).toBe('payment.settled');
  });
  it('turns a bank refusal into a bounce with the reason, and a card decline into a failed attempt', () => {
    const e = intentEvent(intent('requires_payment_method', { last_payment_error: { code: 'payment_intent_payment_attempt_failed', decline_code: 'insufficient_funds' } }), TENANT);
    expect(e).toMatchObject({ type: 'payment.returned', returnCode: 'insufficient_funds' });
    const card = intentEvent(intent('requires_payment_method', { last_payment_error: { type: 'card_error', code: 'card_declined', decline_code: 'generic_decline' } }), TENANT, 'card');
    expect(card).toMatchObject({ type: 'payment.failed', method: 'card', returnCode: 'generic_decline' });
  });
  it('does not call an unfinished checkout a bounce', () => {
    expect(intentEvent(intent('requires_payment_method'), TENANT)).toBeNull();
    expect(intentEvent(intent('requires_action'), TENANT)).toBeNull();
  });
  it('ignores a payment that is not ours, or belongs to another workspace', () => {
    expect(intentEvent(intent('succeeded', { metadata: {} }), TENANT)).toBeNull();
    expect(intentEvent(intent('succeeded'), '33333333-3333-4333-8333-333333333333')).toBeNull();
  });
  it('keeps return codes within the limit', () => {
    const e = intentEvent(intent('requires_payment_method', { last_payment_error: { code: 'x', decline_code: 'a_very_long_decline_code_from_the_bank' } }), TENANT);
    expect(e?.returnCode?.length).toBeLessThanOrEqual(20);
  });
});

describe('Stripe webhook reader', () => {
  const p = stripeProcessor(keys, TENANT);
  // The reader asks Stripe which kind of payment method was used (the event carries only its id).
  let kind = 'us_bank_account';
  beforeEach(() => { kind = 'us_bank_account'; setStripeFactory(() => ({ paymentIntents: { retrieve: async () => ({ ...intent('succeeded'), payment_method: { type: kind } }) }, webhooks: new Stripe('sk_test_x').webhooks }) as unknown as Stripe); });
  afterEach(() => setStripeFactory(null));
  it('records a card payment as a card, and a bank transfer as ACH', async () => {
    kind = 'card';
    const a = signed('payment_intent.succeeded', intent('succeeded'));
    expect(await p.readWebhook(a.body, a.header)).toMatchObject({ type: 'payment.settled', method: 'card' });
    kind = 'us_bank_account';
    const b = signed('payment_intent.succeeded', intent('succeeded'));
    expect(await p.readWebhook(b.body, b.header)).toMatchObject({ method: 'ach' });
  });
  it('accepts an event signed with the business\'s secret', async () => {
    const { body, header } = signed('payment_intent.succeeded', intent('succeeded'));
    expect(await p.readWebhook(body, header)).toMatchObject({ type: 'payment.settled', ref: 'tp_abc', amountMinor: 180_000 });
  });
  it('refuses a wrong secret, a changed body and an old timestamp', async () => {
    const a = signed('payment_intent.succeeded', intent('succeeded'), 'whsec_someoneelse');
    await expect(Promise.resolve().then(() => p.readWebhook(a.body, a.header))).rejects.toMatchObject({ code: 'forbidden' });
    const b = signed('payment_intent.succeeded', intent('succeeded'));
    await expect(Promise.resolve().then(() => p.readWebhook(b.body.replace('180000', '1'), b.header))).rejects.toMatchObject({ code: 'forbidden' });
    const c = signed('payment_intent.succeeded', intent('succeeded'), keys.webhookSecret, Math.floor(Date.now() / 1000) - 3600);
    await expect(Promise.resolve().then(() => p.readWebhook(c.body, c.header))).rejects.toMatchObject({ code: 'forbidden' });
  });
  it('acknowledges events that are not about rent', async () => {
    const { body, header } = signed('customer.created', { id: 'cus_1', object: 'customer' });
    expect(await p.readWebhook(body, header)).toBeNull();
  });
  it('reads a bank return after payment (a dispute) from the payment it belongs to', async () => {
    setStripeFactory(() => ({ paymentIntents: { retrieve: async () => intent('succeeded') }, webhooks: new Stripe('sk_test_x').webhooks }) as unknown as Stripe);
    try {
      const { body, header } = signed('charge.dispute.created', { id: 'dp_1', object: 'dispute', payment_intent: 'pi_1', reason: 'insufficient_funds' });
      expect(await stripeProcessor(keys, TENANT).readWebhook(body, header)).toMatchObject({ type: 'payment.returned', ref: 'tp_abc', returnCode: 'insufficient_funds' });
    } finally { setStripeFactory(null); }
  });
});

describe('webhook set-up', () => {
  const made: { url: string; enabled_events: string[] }[] = [];
  afterEach(() => setStripeFactory(null));
  it('asks Stripe for the four rent events and returns the signing secret Stripe makes', async () => {
    setStripeFactory(() => ({ webhookEndpoints: { create: async (p: { url: string; enabled_events: string[] }) => { made.push(p); return { id: 'we_1', secret: 'whsec_made1' }; } } }) as unknown as Stripe);
    const w = await createRentWebhook(keys, 'https://app.example.test/api/property/webhooks/stripe/t1', 't1');
    expect(w).toEqual({ id: 'we_1', secret: 'whsec_made1' });
    expect(made[0]!.enabled_events).toContain('charge.dispute.created');
  });
  it('refuses an address Stripe cannot reach, in plain words, without calling Stripe', async () => {
    setStripeFactory(() => { throw new Error('should not be called'); });
    for (const url of ['http://localhost:3000/x', 'http://app.example.test/x', 'https://localhost/x', 'https://127.0.0.1/x']) await expect(createRentWebhook(keys, url, 't1')).rejects.toThrow(/public https address/);
  });
  it('says what went wrong when Stripe refuses, and never blocks removal when Stripe is unreachable', async () => {
    setStripeFactory(() => ({ webhookEndpoints: { create: async () => { throw new Error('Invalid URL'); }, del: async () => { throw new Error('offline'); } } }) as unknown as Stripe);
    await expect(createRentWebhook(keys, 'https://app.example.test/x', 't1')).rejects.toThrow(/Invalid URL.*Save again/);
    expect(await deleteRentWebhook(keys, 'we_1')).toBe(false);
  });
});

describe('Stripe key shape', () => {
  it('accepts matching test or live keys', () => {
    expect(() => checkKeyShape(keys)).not.toThrow();
    expect(() => checkKeyShape({ secretKey: 'sk_live_abc', publishableKey: 'pk_live_abc', webhookSecret: 'whsec_x', mode: 'live' })).not.toThrow();
  });
  it('refuses a live key saved as testing (and the reverse): money could move by mistake', () => {
    expect(() => checkKeyShape({ ...keys, secretKey: 'sk_live_abc' })).toThrow(/sk_test_/);
    expect(() => checkKeyShape({ ...keys, mode: 'live' })).toThrow(/sk_live_/);
  });
  it('refuses a mixed pair and a bad signing secret; the secret is optional when only the two keys are typed', () => {
    expect(() => checkKeyShape({ ...keys, publishableKey: 'pk_live_abc' })).toThrow(/pk_test_/);
    expect(() => checkKeyShape({ ...keys, webhookSecret: 'abc' })).toThrow(/whsec_/);
    expect(() => checkKeyShape({ ...keys, webhookSecret: '' })).not.toThrow();
    expect(() => checkKeyShape({ ...keys, webhookSecret: '' }, { needWebhook: true })).toThrow(/whsec_/);
  });
});
