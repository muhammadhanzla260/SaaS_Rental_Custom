/**
 * Stripe webhooks (payment plan, release 2) against the real database, with no Stripe account: events are
 * signed locally with Stripe's own test helper. Checks the signature gate, the private address lookup,
 * disputes reaching the office, dashboard refunds updating the order, and resends changing nothing.
 */
import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { sql } from 'drizzle-orm';
import Stripe from 'stripe';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { orderSchema, parsePreferences, productSchema } from '@rental/core';
import { customerSchema } from '@rental/kernel';
import { createDb, createOrder, createProduct, getIntegrations, getOrder, listLocations, recordPayment, savePaymentAccount, schema, setupOrganization, stripeAccountSecrets, stripeWebhookTarget } from '@rental/db';
import { createCustomer } from '@rental/platform';
import { handleStripeEvent, StripeSignatureError, verifyStripeEvent } from './stripe-events';

// Same .env as the other database tests; variables already set (a test database) win.
try { process.loadEnvFile(resolve(import.meta.dirname, '../../../.env')); } catch { /* no .env */ }
const app = createDb(process.env.DATABASE_URL!, { max: 4 });
const owner = createDb(process.env.DATABASE_URL_OWNER!, { max: 2 });
const db = app.db;
const run = randomUUID().slice(0, 8);
const actor = { type: 'user' as const, userId: `wh-${run}` };
const prefs = parsePreferences({});
const WHSEC = `whsec_test${run}`;
const signer = new Stripe('sk_test_local', { maxNetworkRetries: 0 });
let tenantId = '';
let orderId = '';
let token = '';
const intent = `pi_test_${run}`;

const sign = (payload: string, secret = WHSEC) => signer.webhooks.generateTestHeaderString({ payload, secret });
const ev = (type: string, object: Record<string, unknown>, id = `evt_${randomUUID().slice(0, 12)}`) => JSON.stringify({ id, object: 'event', type, data: { object }, api_version: '2024-06-20', created: Math.floor(Date.now() / 1000) });

beforeAll(async () => {
  await owner.db.insert(schema.users).values({ id: actor.userId, name: 'WH Owner', email: `wh-${run}@example.test` });
  tenantId = (await setupOrganization(db, { userId: actor.userId }, {
    slug: `wh-${run}`, name: 'Webhook Rentals', location: { name: 'Austin', code: 'AUS', address: { line1: '700 Congress Ave', city: 'Austin', country: 'US', lat: 30.2692, lng: -97.7428 } },
  })).id;
  const locationId = (await listLocations(db, tenantId))[0]!.id;
  await savePaymentAccount(db, tenantId, actor, null, { provider: 'stripe', publishableKey: 'pk_test_local', secretKey: 'sk_test_local', webhookSecret: WHSEC });
  token = (await getIntegrations(db, tenantId)).orgPayments!.webhookToken!;
  const castle = await createProduct(db, tenantId, actor, productSchema.parse({ name: 'Castle', priceStaffed: 300, baseHours: 4, inventory: { [locationId]: { owned: 2 } } }));
  const customer = await createCustomer(db, tenantId, actor, customerSchema.parse({ firstName: 'Ana', lastName: 'Ruiz', email: `ana-${run}@example.test`, phone: '512-555-0177', address: { country: 'US' } }));
  orderId = (await createOrder(db, tenantId, actor, orderSchema.parse({
    customerId: customer.id, locationId, startsAt: new Date(Date.UTC(2027, 6, 3, 16)), endsAt: new Date(Date.UTC(2027, 6, 3, 21)),
    eventAddress: { line1: '1100 Congress Ave', city: 'Austin', country: 'US', lat: 30.2747, lng: -97.7404 },
    lines: [{ productId: castle.id, quantity: 1, serviceMode: 'staffed' }],
  }), prefs)).id;
  // A $100 card payment as if Stripe took it (the gateway reference is the PaymentIntent).
  const r = await recordPayment(db, tenantId, actor, orderId, prefs, { method: 'cash', amount: 100, receipt: false });
  await owner.db.execute(sql`update payments set method = 'card', gateway = 'stripe', gateway_ref = ${intent} where id = ${r.payment.id}::uuid`);
});

afterAll(async () => {
  await owner.db.execute(sql`delete from webhook_events where tenant_id = ${tenantId}::uuid`);
  await owner.db.execute(sql`delete from audit_log where tenant_id = ${tenantId}::uuid`);
  await owner.db.execute(sql`delete from tenants where id = ${tenantId}::uuid`);
  await owner.db.execute(sql`delete from users where id = ${actor.userId}`);
  await app.client.end();
  await owner.client.end();
});

describe('Stripe webhooks', () => {
  it('each card account has its own private address, and its signing secret is stored encrypted', async () => {
    expect(token).toMatch(/^[a-f0-9]{32}$/);
    expect(await stripeWebhookTarget(db, token)).toMatchObject({ tenantId });
    expect(await stripeWebhookTarget(db, 'f'.repeat(32))).toBeNull();
    expect(await stripeWebhookTarget(db, 'short')).toBeNull();
    const [row] = (await owner.db.execute(sql`select webhook_secret_enc from payment_accounts where tenant_id = ${tenantId}::uuid`)) as unknown as { webhook_secret_enc: string }[];
    expect(row!.webhook_secret_enc).not.toContain('whsec_');
    const target = (await stripeWebhookTarget(db, token))!;
    expect((await stripeAccountSecrets(db, tenantId, target.accountId))!.webhookSecret).toBe(WHSEC);
    expect((await getIntegrations(db, tenantId)).orgPayments).toMatchObject({ hasWebhookSecret: true });
    expect(JSON.stringify(await getIntegrations(db, tenantId))).not.toContain(WHSEC);
  });

  it('only events signed with this account\'s secret are read', () => {
    const body = ev('charge.dispute.created', { id: 'dp_1' });
    expect(verifyStripeEvent(body, sign(body), WHSEC).type).toBe('charge.dispute.created');
    expect(() => verifyStripeEvent(body, sign(body, 'whsec_someoneelse'), WHSEC)).toThrow(StripeSignatureError);
    expect(() => verifyStripeEvent(body.replace('dp_1', 'dp_2'), sign(body), WHSEC)).toThrow(StripeSignatureError);
    expect(() => verifyStripeEvent(body, null, WHSEC)).toThrow(StripeSignatureError);
  });

  it('a dispute reaches the office at once, and a resend of the same event changes nothing', async () => {
    const body = ev('charge.dispute.created', { id: `dp_${run}`, object: 'dispute', amount: 10000, payment_intent: intent, reason: 'fraudulent', status: 'needs_response' }, `evt_dispute_${run}`);
    const e = verifyStripeEvent(body, sign(body), WHSEC);
    expect((await handleStripeEvent(db, tenantId, e)).result).toBe('dispute needs_response');
    expect((await handleStripeEvent(db, tenantId, e)).duplicate).toBe(true);
    const alerts = (await owner.db.execute(sql`select meta from messages where tenant_id = ${tenantId}::uuid and type = 'payment_alert'`)) as unknown as { meta: { reason: string } }[];
    expect(alerts.some((a) => /disputed the \$100\.00 card payment/.test(a.meta.reason))).toBe(true);
  });

  it('a refund made in the Stripe dashboard is recorded and the balance goes back up; our own refunds are left alone', async () => {
    const before = (await getOrder(db, tenantId, orderId))!.paidCents;
    const body = ev('charge.refunded', {
      id: `ch_${run}`, object: 'charge', payment_intent: intent,
      refunds: { data: [{ id: `re_dash_${run}`, amount: 4000, status: 'succeeded', reason: 'requested_by_customer', metadata: {} }, { id: `re_ours_${run}`, amount: 1000, status: 'succeeded', metadata: { source: 'tentpole' } }] },
    });
    const r = await handleStripeEvent(db, tenantId, verifyStripeEvent(body, sign(body), WHSEC));
    expect(r.result).toBe('1 refund(s) recorded');
    expect((await getOrder(db, tenantId, orderId))!.paidCents).toBe(before - 4000);
    // The same refund arriving in a new event is still recorded only once.
    const again = ev('charge.refunded', { id: `ch_${run}`, object: 'charge', payment_intent: intent, refunds: { data: [{ id: `re_dash_${run}`, amount: 4000, status: 'succeeded', metadata: {} }] } });
    expect((await handleStripeEvent(db, tenantId, verifyStripeEvent(again, sign(again), WHSEC))).result).toBe('no new refunds');
  });

  it('a payment that is not ours (other metadata) is never booked', async () => {
    const body = ev('payment_intent.succeeded', { id: 'pi_other', object: 'payment_intent', metadata: { tenant_id: randomUUID(), order_id: orderId } });
    expect((await handleStripeEvent(db, tenantId, verifyStripeEvent(body, sign(body), WHSEC))).result).toBe('not one of ours');
  });
});

describe('Stripe webhooks: QA fixes (2 Dec)', () => {
  it('JG-01: a full refund in Stripe that includes the card fee takes off only what the payment added', async () => {
    const intent2 = `pi_fee_${run}`;
    const pay = await recordPayment(db, tenantId, actor, orderId, prefs, { method: 'cash', amount: 50, receipt: false });
    await owner.db.execute(sql`update payments set method = 'card', gateway = 'stripe', gateway_ref = ${intent2}, fee_cents = 150 where id = ${pay.payment.id}::uuid`);
    const before = (await getOrder(db, tenantId, orderId))!.paidCents;
    const body = ev('charge.refunded', { id: `ch_fee_${run}`, object: 'charge', payment_intent: intent2, refunds: { data: [{ id: `re_fee_${run}`, amount: 5150, status: 'succeeded', metadata: {} }] } });
    await handleStripeEvent(db, tenantId, verifyStripeEvent(body, sign(body), WHSEC));
    expect((await getOrder(db, tenantId, orderId))!.paidCents).toBe(before - 5000);
    const [row] = (await owner.db.execute(sql`select amount_cents, reason from refunds where gateway_ref = ${`re_fee_${run}`}`)) as unknown as { amount_cents: string; reason: string }[];
    expect(Number(row!.amount_cents)).toBe(5000);
    expect(row!.reason).toMatch(/card fee/);
  });

  it('JG-06: the same event id in two workspaces is two events, not a duplicate', async () => {
    const body = ev('charge.dispute.created', { id: 'dp_x', object: 'dispute', amount: 100, payment_intent: 'pi_nobody', reason: 'general', status: 'needs_response' }, `evt_shared_${run}`);
    const e = verifyStripeEvent(body, sign(body), WHSEC);
    expect((await handleStripeEvent(db, tenantId, e)).duplicate).toBe(false);
    const other = randomUUID();
    expect((await handleStripeEvent(db, other, e)).duplicate).toBe(false);
    await owner.db.execute(sql`delete from webhook_events where tenant_id = ${other}::uuid`);
  });
});
