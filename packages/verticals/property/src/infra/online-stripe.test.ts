/** Stripe as the rent processor, against the real database and a fake Stripe (no network, no keys). */
import { randomUUID } from 'node:crypto';
import Stripe from 'stripe';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { sql } from 'drizzle-orm';
import { customerSchema } from '@rental/kernel';
import { schema, setupWorkspace, testDb } from '../testing';
import { withTenant } from '@rental/platform-db';
import { createCustomer } from '@rental/platform';
import { createLease, createProperty, setupTrustAccounting } from './setup';
import { leaseBalance, postCharge } from './rent';
import { requestOwnerContribution } from './bills';
import { ownerStartPayment, ownerStripeCheckout } from './owner-payments';
import { setPropertySetting } from './config';
import { P } from '../domain/settings';
import { removeConnection, saveConnection } from './connections';
import { setStripeFactory } from './stripe-rent';
import {
  checkStripePayments, connectStripeGateway, gatewayState, receiveProcessorWebhook, runAutopay, stripeAutopaySetup, stripeCheckout, syncStripePayment, tenantEnrollAutopay, tenantPayState, tenantStartPayment,
} from './online';

// These tests use their own keys and a fake Stripe: keys in the developer's .env (the local-testing fallback) must not leak in.
for (const k of ['PROPERTY_STRIPE_PUBLISHABLE_KEY', 'PROPERTY_STRIPE_SECRET_KEY', 'PROPERTY_STRIPE_WEBHOOK_SECRET']) delete process.env[k];
// A webhook can only be made for a public https address.
process.env.APP_URL = 'https://rent.example.test';
const app = testDb(process.env.DATABASE_URL!, { max: 6 });
const owner = testDb(process.env.DATABASE_URL_OWNER!, { max: 1 });
const db = app.db;
const run = randomUUID().slice(0, 8);
const actor = { type: 'user' as const, userId: `ostripe-${run}`, role: 'owner' };
const today = new Date().toISOString().slice(0, 10);
const keys = { publishableKey: 'pk_test_dbtest1', secretKey: 'sk_test_dbtest1', webhookSecret: 'whsec_dbtest1' };
// What a business types in: the two keys. The signing secret comes from Stripe when Rent Hatch makes the webhook.
const typed = { publishableKey: keys.publishableKey, secretKey: keys.secretKey };
const hooks: { url: string; enabled_events: string[] }[] = [];
const deleted: string[] = [];
let tenantId = '';
let n = 0;

// --- a fake Stripe: just enough of the API we call, remembering what it was asked -----------------
type Fake = Record<string, unknown> & { id: string; status: string; metadata?: Record<string, string> };
const intents = new Map<string, Fake>();
const setups = new Map<string, Fake>();
const calls: { amount: number; allowed_payment_method_types: string[]; metadata: Record<string, string>; payment_method?: string; off_session?: boolean; confirm?: boolean }[] = [];
let seq = 0;
const fake = {
  accounts: { retrieveCurrent: async () => ({ id: 'acct_test', settings: { dashboard: { display_name: 'M and G (Stripe test)' } } }) },
  customers: { create: async () => ({ id: `cus_t${++seq}` }) },
  webhookEndpoints: {
    create: async (p: { url: string; enabled_events: string[] }) => { hooks.push(p); return { id: `we_t${++seq}`, secret: keys.webhookSecret }; },
    del: async (id: string) => { deleted.push(id); return { id, deleted: true }; },
  },
  paymentIntents: {
    create: async (p: (typeof calls)[number] & { customer: string }) => {
      calls.push(p);
      const id = `pi_t${++seq}`;
      const pi = { id, object: 'payment_intent', status: p.confirm ? 'processing' : 'requires_payment_method', client_secret: `${id}_secret_x`, amount: p.amount, metadata: p.metadata, last_payment_error: null };
      intents.set(id, pi);
      return pi;
    },
    retrieve: async (id: string) => intents.get(id),
  },
  setupIntents: {
    create: async (p: { customer: string; metadata: Record<string, string> }) => {
      const id = `seti_t${++seq}`;
      setups.set(id, { id, status: 'requires_payment_method', customer: p.customer, metadata: p.metadata, client_secret: `${id}_secret_x` });
      return setups.get(id);
    },
    retrieve: async (id: string) => setups.get(id),
  },
  webhooks: new Stripe('sk_test_x').webhooks,
};

const event = (type: string, object: unknown, secret = keys.webhookSecret) => {
  const body = JSON.stringify({ id: `evt_${++seq}`, object: 'event', type, created: Math.floor(Date.now() / 1000), data: { object } });
  return { body, sig: new Stripe('sk_test_x').webhooks.generateTestHeaderString({ payload: body, secret }) };
};
const deliver = (type: string, object: unknown) => { const e = event(type, object); return receiveProcessorWebhook(db, tenantId, 'stripe', e.body, e.sig); };
const setStatus = (pi: string, status: string, extra: Record<string, unknown> = {}) => Object.assign(intents.get(pi)!, { status }, extra);

async function person(first: string) {
  n++;
  return (await createCustomer(db, tenantId, actor, customerSchema.parse({ firstName: first, lastName: 'S', email: `${first}-${n}-${run}@example.test`, address: { country: 'US' } }))).id;
}
async function home() {
  const p = await createProperty(db, tenantId, actor, { code: `S${++n}`, name: 'Stripe home', line1: '1 Elm', city: 'San Antonio', region: 'TX', owners: [{ partyId: await person('owner'), shareBp: 10_000 }], managementBp: 800, startsOn: '2026-01-01' });
  const tenant = await person('tenant');
  const leaseId = await createLease(db, tenantId, actor, { unitId: p.unitId, tenantPartyId: tenant, startsOn: '2026-01-01', rentMinor: 150_000, chargePlacementFee: false });
  await postCharge(db, tenantId, actor, { leaseId, code: 'rent', amountMinor: 150_000, dueOn: today });
  return { ...p, leaseId, tenant };
}
const q = <T extends Record<string, unknown>>(query: ReturnType<typeof sql>) => withTenant(db, tenantId, async (tx) => Array.from(await tx.execute<T>(query)));
const pay = async (h: { leaseId: string; tenant: string }, amountMinor = 150_000) => {
  const id = await tenantStartPayment(db, tenantId, h.tenant, { leaseId: h.leaseId, amountMinor });
  await stripeCheckout(db, tenantId, h.tenant, id);
  const [r] = await q<{ provider_ref: string }>(sql`select provider_ref from property.payment_requests where id = ${id}`);
  return { id, pi: r!.provider_ref };
};

beforeAll(async () => {
  setStripeFactory(() => fake as unknown as Stripe);
  await owner.db.insert(schema.users).values({ id: actor.userId, name: 'Stripe', email: `ostripe-${run}@example.test` });
  tenantId = (await setupWorkspace(db, { userId: actor.userId }, {
    slug: `ostripe-${run}`, name: 'M and G stripe',
    location: { name: 'San Antonio', code: 'SAT', address: { line1: '1 Main', city: 'San Antonio', country: 'US', lat: 29.42, lng: -98.49 } },
  })).id;
  const bank = { institution: 'Test Bank', title: 'M and G', routingNumber: '111000025', accountNumber: '000123456' };
  await setupTrustAccounting(db, tenantId, actor, { trust: bank, operating: bank });
});
afterAll(async () => {
  setStripeFactory(null);
  await app.client.end();
  await owner.client.end();
});

describe('connecting Stripe', () => {
  it('refuses a live key saved as testing, then connects once Stripe accepts the keys', async () => {
    await expect(saveConnection(db, tenantId, actor, { kind: 'payments', provider: 'stripe', mode: 'sandbox', fields: { ...typed, secretKey: 'sk_live_abc123' } })).rejects.toThrow(/sk_test_/);
    const h = await home();
    expect((await tenantPayState(db, tenantId, h.tenant)).leases[0]!.blocked).toMatch(/not available/);
    await expect(connectStripeGateway(db, tenantId, actor)).rejects.toThrow(/Save your Stripe keys/);
    await saveConnection(db, tenantId, actor, { kind: 'payments', provider: 'stripe', mode: 'sandbox', fields: typed });
    const r = await connectStripeGateway(db, tenantId, actor);
    // Rent Hatch, not the business, set up the webhook at Stripe for this workspace's address, with the events we act on.
    expect(hooks.at(-1)).toMatchObject({ url: `https://rent.example.test/api/property/webhooks/stripe/${tenantId}`, enabled_events: ['payment_intent.processing', 'payment_intent.succeeded', 'payment_intent.payment_failed', 'charge.dispute.created', 'charge.dispute.updated', 'charge.dispute.closed', 'refund.created', 'refund.updated', 'refund.failed'] });
    expect(r).toEqual({ account: 'M and G (Stripe test)', mode: 'sandbox' });
    expect(await gatewayState(db, tenantId)).toMatchObject({ provider: 'stripe', enabled: true, test: false, sandbox: true });
    const state = await tenantPayState(db, tenantId, h.tenant);
    expect(state).toMatchObject({ provider: 'stripe', sandbox: true });
    expect(state.leases[0]!.blocked).toBeNull();
  });
});

it('will not turn on before there is a trust account to record the money in', async () => {
  const bare = (await setupWorkspace(db, { userId: actor.userId }, { slug: `nobank-${run}`, name: 'No bank yet' })).id;
  await saveConnection(db, bare, actor, { kind: 'payments', provider: 'stripe', mode: 'sandbox', fields: typed });
  await expect(connectStripeGateway(db, bare, actor)).rejects.toThrow(/Add your bank accounts first/);
});

describe('on a local computer', () => {
  it('works with test keys and no webhook: the worker asks Stripe, and nothing unsigned is believed', async () => {
    const before = { ...process.env };
    process.env.APP_URL = 'http://localhost:3012';
    try {
      const made = hooks.length;
      await saveConnection(db, tenantId, actor, { kind: 'payments', provider: 'stripe', mode: 'sandbox', fields: typed });
      expect(await connectStripeGateway(db, tenantId, actor)).toMatchObject({ mode: 'sandbox' });
      expect(hooks.length).toBe(made);
      const h = await home();
      const [c] = await requestOwnerContribution(db, tenantId, actor, { propertyId: h.propertyId, amountMinor: 50_000, reason: 'Repair reserve', isReserve: true });
      const [o] = await q<{ party: string }>(sql`select owner_party_id as party from property.owner_contributions where id = ${c!}`);
      const payment = await ownerStartPayment(db, tenantId, o!.party, c!);
      await ownerStripeCheckout(db, tenantId, o!.party, payment);
      const [p] = await q<{ ref: string }>(sql`select provider_ref as ref from property.owner_payments where id = ${payment}`);
      const state = async () => (await q(sql`select status, cleared from property.owner_contributions where id = ${c!}`))[0];
      await checkStripePayments(db, tenantId);
      expect(await state()).toEqual({ status: 'requested', cleared: false });
      setStatus(p!.ref, 'processing');
      expect(await checkStripePayments(db, tenantId)).toEqual({ asked: 1, failed: 0 });
      expect(await state()).toEqual({ status: 'received', cleared: false });
      setStatus(p!.ref, 'succeeded');
      const fakeNews = event('payment_intent.succeeded', intents.get(p!.ref), 'whsec_');
      await expect(receiveProcessorWebhook(db, tenantId, 'stripe', fakeNews.body, fakeNews.sig)).rejects.toThrow(/Bad signature/);
      await checkStripePayments(db, tenantId);
      expect(await state()).toEqual({ status: 'received', cleared: true });
      expect(await checkStripePayments(db, tenantId)).toEqual({ asked: 0, failed: 0 });
    } finally {
      process.env.APP_URL = before.APP_URL;
      await saveConnection(db, tenantId, actor, { kind: 'payments', provider: 'stripe', mode: 'sandbox', fields: typed });
      await connectStripeGateway(db, tenantId, actor);
      deleted.length = 0;
    }
  });
});

describe('the webhook', () => {
  it('is taken out of Stripe when the keys are replaced or removed; removing the keys stops online payments', async () => {
    const first = hooks.length;
    await saveConnection(db, tenantId, actor, { kind: 'payments', provider: 'stripe', mode: 'sandbox', fields: typed });
    expect(deleted.length).toBe(1);
    await connectStripeGateway(db, tenantId, actor);
    expect(hooks.length).toBe(first + 1);
    await removeConnection(db, tenantId, actor, 'payments');
    expect(deleted.length).toBe(2);
    expect((await gatewayState(db, tenantId))?.enabled).toBe(false);
    // Put it back for the rest of the tests.
    await saveConnection(db, tenantId, actor, { kind: 'payments', provider: 'stripe', mode: 'sandbox', fields: typed });
    await connectStripeGateway(db, tenantId, actor);
    expect((await gatewayState(db, tenantId))?.enabled).toBe(true);
  });
});

describe('a tenant pays by bank transfer', () => {
  it('opens one Stripe payment for the payment plus fee, then follows it to cleared', async () => {
    const h = await home();
    await setPropertySetting(db, tenantId, actor, P.onlineFeePayer.key, 'tenant', h.propertyId);
    await setPropertySetting(db, tenantId, actor, P.onlineFeeFlatMinor.key, 100, h.propertyId);
    const { id, pi } = await pay(h);
    const made = calls.at(-1)!;
    expect(made.amount).toBe(150_000 + 100);
    expect(made.allowed_payment_method_types).toEqual(['us_bank_account']);
    expect(made.metadata).toMatchObject({ tenantId, leaseId: h.leaseId, amountMinor: '150000', feeMinor: '100' });
    // Opening the form twice makes no second payment at Stripe.
    const before = calls.length;
    await stripeCheckout(db, tenantId, h.tenant, id);
    expect(calls.length).toBe(before);
    // Not finished by the tenant yet: nothing to report.
    expect(await syncStripePayment(db, tenantId, h.tenant, id)).toBeNull();
    // The tenant confirmed; the bank has the debit on its way.
    setStatus(pi, 'processing');
    await syncStripePayment(db, tenantId, h.tenant, id);
    expect((await q<{ status: string }>(sql`select status from property.payment_requests where id = ${id}`))[0]!.status).toBe('pending');
    expect(await leaseBalance(db, tenantId, h.leaseId)).toBe(0);
    // Stripe's webhook says it succeeded: cleared, and trust is credited the payment only (never the fee).
    setStatus(pi, 'succeeded');
    const r = await deliver('payment_intent.succeeded', intents.get(pi));
    expect(r.status).toBe('cleared');
    const [row] = await q<{ status: string; receipt: string; amount: string }>(sql`select r.status, x.status as receipt, x.amount_minor::text as amount from property.payment_requests r join property.receipts x on x.id = r.receipt_id where r.id = ${id}`);
    expect(row).toEqual({ status: 'settled', receipt: 'cleared', amount: '150000' });
    // The same event again changes nothing.
    await deliver('payment_intent.succeeded', intents.get(pi));
    expect((await q(sql`select 1 from property.receipts where lease_id = ${h.leaseId}`)).length).toBe(1);
  });

  it('a bank refusal after the debit started is a bounce: the payment reverses and the returned-payment fee is charged', async () => {
    const h = await home();
    const { id, pi } = await pay(h, 100_000);
    setStatus(pi, 'processing');
    await deliver('payment_intent.processing', intents.get(pi));
    setStatus(pi, 'requires_payment_method', { last_payment_error: { code: 'payment_intent_payment_attempt_failed', decline_code: 'insufficient_funds' } });
    await deliver('payment_intent.payment_failed', intents.get(pi));
    expect((await q<{ status: string }>(sql`select status from property.payment_requests where id = ${id}`))[0]!.status).toBe('returned');
    expect(await leaseBalance(db, tenantId, h.leaseId)).toBe(150_000 + 3_000);
    expect((await q<{ amount_minor: string }>(sql`select amount_minor::text from property.charges where lease_id = ${h.leaseId} and code = 'returned_fee'`)).map((c) => Number(c.amount_minor))).toEqual([3_000]);
  });

  it('a refusal that arrives with no earlier "processing" event is still a bounce', async () => {
    const h = await home();
    const { id, pi } = await pay(h, 100_000);
    setStatus(pi, 'requires_payment_method', { last_payment_error: { code: 'payment_intent_payment_attempt_failed', decline_code: 'account_closed' } });
    await deliver('payment_intent.payment_failed', intents.get(pi));
    expect((await q<{ status: string }>(sql`select status from property.payment_requests where id = ${id}`))[0]!.status).toBe('returned');
    expect(await leaseBalance(db, tenantId, h.leaseId)).toBe(150_000 + 3_000);
  });

  it('a bank return after Stripe reported it paid (a dispute) reverses the payment', async () => {
    const h = await home();
    const { pi } = await pay(h);
    setStatus(pi, 'succeeded');
    await deliver('payment_intent.succeeded', intents.get(pi));
    expect(await leaseBalance(db, tenantId, h.leaseId)).toBe(0);
    await deliver('charge.dispute.created', { id: 'dp_1', object: 'dispute', payment_intent: pi, reason: 'insufficient_funds' });
    expect(await leaseBalance(db, tenantId, h.leaseId)).toBeGreaterThanOrEqual(150_000);
    expect((await q<{ status: string }>(sql`select status from property.receipts where lease_id = ${h.leaseId}`))[0]!.status).toBe('returned');
  });

  it('refuses a forged webhook and acknowledges events that are not about rent', async () => {
    await expect(receiveProcessorWebhook(db, tenantId, 'stripe', '{"type":"payment_intent.succeeded"}', 't=1,v1=bad')).rejects.toThrow(/signature/i);
    const wrong = event('payment_intent.succeeded', {}, 'whsec_someoneelse');
    await expect(receiveProcessorWebhook(db, tenantId, 'stripe', wrong.body, wrong.sig)).rejects.toThrow(/signature/i);
    expect((await deliver('customer.created', { id: 'cus_x', object: 'customer' })).status).toBe('ignored');
  });
});

describe('card payments', () => {
  it('are offered only when the business turned them on, and are recorded as a card', async () => {
    const h = await home();
    // Off by default: bank transfer only.
    await pay(h);
    expect(calls.at(-1)!.allowed_payment_method_types).toEqual(['us_bank_account']);
    await setPropertySetting(db, tenantId, actor, P.paymentMethods.key, ['ach', 'card', 'check'], h.propertyId);
    const { pi } = await pay(h);
    expect(calls.at(-1)!.allowed_payment_method_types).toEqual(['us_bank_account', 'card']);
    // Only card turned on: no bank transfer offered.
    await setPropertySetting(db, tenantId, actor, P.paymentMethods.key, ['card', 'check'], h.propertyId);
    await pay(h);
    expect(calls.at(-1)!.allowed_payment_method_types).toEqual(['card']);
    // The tenant paid by card: Stripe reports it paid at once and the receipt says card.
    setStatus(pi, 'succeeded', { payment_method: { id: 'pm_card', type: 'card' } });
    await deliver('payment_intent.succeeded', intents.get(pi));
    const [x] = await q<{ method: string; status: string }>(sql`select x.method, x.status from property.receipts x join property.payment_requests r on r.receipt_id = x.id where r.provider_ref = ${pi}`);
    expect(x).toEqual({ method: 'card', status: 'cleared' });
  });

  it('a declined card is a failed attempt, not a bounce: no fee, no lock-out (QA F-61)', async () => {
    const h = await home();
    await setPropertySetting(db, tenantId, actor, P.paymentMethods.key, ['ach', 'card', 'check'], h.propertyId);
    const { id, pi } = await pay(h);
    setStatus(pi, 'requires_payment_method', { payment_method: { id: 'pm_card_x', type: 'card' }, last_payment_error: { type: 'card_error', code: 'card_declined', decline_code: 'generic_decline' } });
    await deliver('payment_intent.payment_failed', intents.get(pi));
    expect((await q<{ status: string }>(sql`select status from property.payment_requests where id = ${id}`))[0]!.status).toBe('failed');
    expect(await q(sql`select id from property.receipts where lease_id = ${h.leaseId}`)).toHaveLength(0);
    expect(await leaseBalance(db, tenantId, h.leaseId)).toBe(150_000);
    expect((await q<{ c: boolean }>(sql`select certified_funds_only as c from property.leases where id = ${h.leaseId}`))[0]!.c).toBe(false);
  });
});

describe('autopay with a saved bank account', () => {
  it('saves the account at Stripe, checks it, then debits it off-session once a month', async () => {
    const h = await home();
    const other = await home();
    const secretId = (s: string) => s.split('_secret_')[0]!;
    const setup = await stripeAutopaySetup(db, tenantId, h.tenant, h.leaseId);
    const si = secretId(setup.clientSecret);
    const fields = { leaseId: h.leaseId, day: 1, maxMinor: 160_000, agree: true as const };
    // The browser says it saved the account, but Stripe says it did not.
    await expect(tenantEnrollAutopay(db, tenantId, h.tenant, { ...fields, setupIntentId: si })).rejects.toThrow(/not saved/);
    await expect(tenantEnrollAutopay(db, tenantId, h.tenant, fields)).rejects.toThrow(/Add your bank account/);
    Object.assign(setups.get(si)!, { status: 'succeeded', payment_method: { id: 'pm_t1', us_bank_account: { last4: '6789', bank_name: 'STRIPE TEST BANK' } } });
    // A saved account from another lease (or another tenant) is not accepted.
    const otherSetup = secretId((await stripeAutopaySetup(db, tenantId, other.tenant, other.leaseId)).clientSecret);
    Object.assign(setups.get(otherSetup)!, { status: 'succeeded', payment_method: { id: 'pm_t2', us_bank_account: { last4: '1111', bank_name: 'OTHER' } } });
    await expect(tenantEnrollAutopay(db, tenantId, h.tenant, { ...fields, setupIntentId: otherSetup })).rejects.toThrow(/does not belong/);
    const id = await tenantEnrollAutopay(db, tenantId, h.tenant, { ...fields, setupIntentId: si });
    const [e] = await q<{ method_token: string; method_label: string; consent_text: string }>(sql`select method_token, method_label, consent_text from property.autopay_enrollments where id = ${id}`);
    expect(e).toMatchObject({ method_token: 'pm_t1', method_label: 'STRIPE TEST BANK ••••6789' });
    expect(e!.consent_text).toMatch(/STRIPE TEST BANK ••••6789/);
    // A new month: Stripe is asked to debit the saved account, with no one at the keyboard.
    await withTenant(db, tenantId, (tx) => tx.execute(sql`update property.autopay_enrollments set last_period = '2000-01' where id = ${id}`));
    expect(await runAutopay(db, tenantId)).toBeGreaterThanOrEqual(1);
    const made = calls.filter((c) => c.metadata.leaseId === h.leaseId).at(-1)!;
    expect(made).toMatchObject({ amount: 150_000, payment_method: 'pm_t1', off_session: true, confirm: true });
    const [r] = await q<{ status: string; provider_ref: string }>(sql`select status, provider_ref from property.payment_requests where autopay_id = ${id}`);
    expect(r!.status).toBe('pending');
    setStatus(r!.provider_ref, 'succeeded');
    await deliver('payment_intent.succeeded', intents.get(r!.provider_ref));
    expect(await leaseBalance(db, tenantId, h.leaseId)).toBe(0);
  });
});

describe('Stripe keys from the environment (local testing)', () => {
  const names = ['PROPERTY_STRIPE_PUBLISHABLE_KEY', 'PROPERTY_STRIPE_SECRET_KEY', 'PROPERTY_STRIPE_WEBHOOK_SECRET'] as const;
  const saved = names.map((k) => process.env[k]);
  const set = (p: string, s: string, w: string) => { process.env[names[0]] = p; process.env[names[1]] = s; process.env[names[2]] = w; };
  afterAll(() => names.forEach((k, i) => (saved[i] === undefined ? delete process.env[k] : (process.env[k] = saved[i]))));
  it('uses complete test keys, and only test keys', async () => {
    const { stripeEnvKeys } = await import('./online');
    set('', '', '');
    expect(stripeEnvKeys()).toBeNull();
    set('pk_test_abc', 'sk_test_abc', 'whsec_abc');
    expect(stripeEnvKeys()).toEqual({ publishableKey: 'pk_test_abc', secretKey: 'sk_test_abc', webhookSecret: 'whsec_abc', mode: 'sandbox' });
    set('pk_live_abc', 'sk_live_abc', 'whsec_abc');
    expect(stripeEnvKeys()).toBeNull();
    set('pk_test_abc', 'sk_test_abc', 'nope');
    expect(stripeEnvKeys()).toBeNull();
  });
});
