/**
 * Phase 2b integration tests: invoices follow the order, payments apply oldest
 * first, gateway payments are idempotent, signatures need every policy.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { sql } from 'drizzle-orm';
import { orderSchema, parsePreferences, productSchema, wallTimeToUtc, type OrderInput } from '@rental/core';
import { customerSchema } from '@rental/kernel';
import '@rental/platform-db/env';
import { createDb } from '../client';
import { tenants, users } from '../schema';
import { createProduct } from './catalog';
import { createCustomer } from '@rental/platform';
import { listLocations } from './locations';
import {
  chargeInProgress, claimChargeLock, latestSignature, listInvoices, recordGatewayPayment, recordGatewayRefund, releaseChargeLock, saveCardTx, signAgreement, syncOrderInvoices,
} from './money';
import { cancelOrder, createOrder, getOrder, orderInputFrom, recordPayment, recordTip, transitionOrder, updateOrder } from './orders';
import { ensureOrderToken, resolveOrderToken } from './messaging';
import { setupOrganization } from './organizations';
import { withTenant } from '../client';

const app = createDb(process.env.DATABASE_URL!, { max: 4 });
const owner = createDb(process.env.DATABASE_URL_OWNER!, { max: 2 });
const db = app.db;
const run = randomUUID().slice(0, 8);
const actor = { type: 'user' as const, userId: `p2b-${run}` };
const prefs = parsePreferences({});
let tenantId = '';
let locationId = '';
let castleId = '';
let popcornId = '';
let customerId = '';

const day = (offsetDays: number) => new Date(Date.now() + offsetDays * 86_400_000).toISOString().slice(0, 10);
const input = (date: string, extra: Partial<Record<string, unknown>> = {}): OrderInput =>
  orderSchema.parse({
    customerId, locationId, startsAt: wallTimeToUtc(date, '13:00', 'America/Chicago'), endsAt: wallTimeToUtc(date, '18:00', 'America/Chicago'),
    eventAddress: { line1: '1100 Congress Ave', city: 'Austin', country: 'US' }, eventMiles: 18.4,
    lines: [{ productId: castleId, quantity: 1 }, { productId: popcornId, quantity: 1 }], ...extra,
  });
const invoicesOf = async (orderId: string) => (await getOrderInvoices(orderId)).filter((i) => i.status !== 'void');
const getOrderInvoices = (orderId: string) => withTenant(db, tenantId, (tx) => tx.execute<{ number: string; kind: string; amount_cents: string; paid_cents: string; status: string; due_on: string }>(
  sql`select number, kind, amount_cents::text, paid_cents::text, status, due_on::text from invoices where tenant_id = ${tenantId}::uuid and order_id = ${orderId}::uuid`,
)).then((r) => [...r].map((x) => ({ number: x.number, kind: x.kind, amount: Number(x.amount_cents), paid: Number(x.paid_cents), status: x.status, dueOn: x.due_on })));

beforeAll(async () => {
  await owner.db.insert(users).values({ id: actor.userId!, name: 'P2b Owner', email: `p2b-${run}@example.test` });
  const t = await setupOrganization(db, { userId: actor.userId! }, {
    slug: `p2b-${run}`, name: 'P2b Rentals',
    location: { name: 'Austin', code: 'AUS', address: { line1: '700 Congress Ave', city: 'Austin', country: 'US', lat: 30.27, lng: -97.74 } },
    taxPercent: 8.25,
  });
  tenantId = t.id;
  locationId = (await listLocations(db, tenantId))[0]!.id;
  castleId = (await createProduct(db, tenantId, actor, productSchema.parse({ name: 'Castle', priceStaffed: 225, baseHours: 4, inventory: { [locationId]: { owned: 5 } } }))).id;
  popcornId = (await createProduct(db, tenantId, actor, productSchema.parse({ name: 'Popcorn', priceStaffed: 75, baseHours: 4, inventory: { [locationId]: { owned: 5 } } }))).id;
  customerId = (await createCustomer(db, tenantId, actor, customerSchema.parse({ firstName: 'Maria', lastName: 'G', email: `m-${run}@example.test`, address: { country: 'US' } }))).id;
});

afterAll(async () => {
  await owner.db.execute(sql`delete from audit_log where tenant_id = ${tenantId}::uuid`);
  await owner.db.delete(tenants).where(sql`${tenants.id} = ${tenantId}::uuid`);
  await owner.db.delete(users).where(sql`${users.id} = ${actor.userId}`);
  await app.client.end();
  await owner.client.end();
});

describe('invoices', () => {
  it('one invoice per order, numbered like the order: total, paid and due follow the payments; receipts carry the number', async () => {
    const event = day(30);
    const o = await createOrder(db, tenantId, actor, input(event), prefs);
    expect(o.totalCents).toBe(61811);
    await transitionOrder(db, tenantId, actor, o.id, 'book', prefs, { booking: { method: 'manual', payMethod: 'check', amount: 185.43 } });
    expect(await invoicesOf(o.id)).toMatchObject([{ number: o.number, kind: 'full', amount: 61811, paid: 18543, status: 'open', dueOn: event }]);
    const r = await recordPayment(db, tenantId, actor, o.id, prefs, { method: 'cash', amount: 100 });
    expect(r.payment.number).toBe(o.number);
    expect(await invoicesOf(o.id)).toMatchObject([{ number: o.number, amount: 61811, paid: 28543, status: 'open' }]);
    const pays = (await getOrder(db, tenantId, o.id))!.payments;
    expect(pays.map((p) => p.number)).toEqual([o.number, o.number]);
  });

  it('a tip on the final payment is on top: the invoice is paid in full, the tip stays with the payment', async () => {
    const o = await createOrder(db, tenantId, actor, input(day(29)), prefs);
    await transitionOrder(db, tenantId, actor, o.id, 'book', prefs, { booking: { method: 'manual', payMethod: 'check', amount: 185.43 } });
    const r = await recordPayment(db, tenantId, actor, o.id, prefs, { method: 'cash', amount: 432.68, tip: 15 });
    expect(r.payment).toMatchObject({ amountCents: 43268, tipCents: 1500 });
    expect(r.order.paidCents).toBe(61811);
    expect(await invoicesOf(o.id)).toMatchObject([{ amount: 61811, paid: 61811, status: 'paid' }]);
  });

  it('edits after the deposit change what is due, both ways ($300 paid stays the deposit; the rest is balance)', async () => {
    const o = await createOrder(db, tenantId, actor, input(day(31)), prefs);
    const { order: booked } = await transitionOrder(db, tenantId, actor, o.id, 'book', prefs, { booking: { method: 'manual', payMethod: 'cash', amount: 185.43 } });
    const full = await getOrder(db, tenantId, o.id);
    const line = { productId: popcornId, quantity: 1, serviceMode: 'staffed' as const, flatRate: false, overridePrice: null, basePrice: null, extraRate: null, taxable: true };
    // Customer adds a popcorn machine: the invoice bills the new total, the deposit already paid counts.
    const bigger = await updateOrder(db, tenantId, actor, o.id, orderInputFrom(full!, full!.lines, [], { lines: [...input(day(31)).lines, line] }), prefs, booked.version);
    expect(bigger.order.totalCents).toBeGreaterThan(61811);
    expect(await invoicesOf(o.id)).toMatchObject([{ number: o.number, amount: bigger.order.totalCents, paid: 18543, status: 'open', dueOn: day(31) }]);
    // Then asks to take the castle off: the invoice shrinks, the deposit paid still counts.
    const again = (await getOrder(db, tenantId, o.id))!;
    const smaller = await updateOrder(db, tenantId, actor, o.id, orderInputFrom(again, again.lines, [], { lines: [line] }), prefs, again.version);
    expect(await invoicesOf(o.id)).toMatchObject([{ amount: smaller.order.totalCents, paid: Math.min(18543, smaller.order.totalCents) }]);
    await cancelOrder(db, tenantId, actor, o.id, prefs, { reason: 'Customer changed plans', outcome: 'wallet', amount: 185.43 });
    expect(await invoicesOf(o.id)).toMatchObject([{ number: o.number, amount: 18543, paid: 18543, status: 'paid' }]); // only what was paid
  });

  it('no deposit → one full invoice', async () => {
    const o = await createOrder(db, tenantId, actor, input(day(32), { deposit: { kind: 'none', value: 0 } }), prefs);
    await transitionOrder(db, tenantId, actor, o.id, 'book', prefs);
    expect(await invoicesOf(o.id)).toMatchObject([{ kind: 'full', amount: o.totalCents, status: 'open' }]);
  });

  it('orderInputFrom round-trips: saving it unchanged keeps the total', async () => {
    const o = await createOrder(db, tenantId, actor, input(day(33), { discount: { kind: 'percent', value: 5 } }), prefs);
    const full = await getOrder(db, tenantId, o.id);
    const again = await updateOrder(db, tenantId, actor, o.id, orderInputFrom(full!, full!.lines, []), prefs, full!.version);
    expect(again.order.totalCents).toBe(o.totalCents);
    expect(again.changed).toBe(0);
  });
});

describe('gateway payments and cards', () => {
  it('records a card payment once, however many times the gateway reports it', async () => {
    const o = await createOrder(db, tenantId, actor, input(day(34)), prefs);
    await transitionOrder(db, tenantId, actor, o.id, 'book', prefs);
    const p = { gateway: 'stripe' as const, ref: `pi_test_${run}`, amountCents: 18543, brand: 'visa', last4: '4242', steps: { authorizedAt: new Date().toISOString() } };
    const first = await recordGatewayPayment(db, tenantId, { type: 'customer' }, o.id, p);
    const second = await recordGatewayPayment(db, tenantId, { type: 'customer' }, o.id, p);
    expect(first.duplicate).toBe(false);
    expect(second.duplicate).toBe(true);
    expect((await getOrder(db, tenantId, o.id))!.paidCents).toBe(18543);
    expect(await invoicesOf(o.id)).toMatchObject([{ number: o.number, paid: 18543, status: 'open' }]);
    expect(first.payment.number).toBe(o.number);
  });

  it('records it once when the same payment is reported many times at the same moment (QA B-21)', async () => {
    const o = await createOrder(db, tenantId, actor, input(day(36)), prefs);
    await transitionOrder(db, tenantId, actor, o.id, 'book', prefs);
    const p = { gateway: 'stripe' as const, ref: `pi_race_${run}`, amountCents: 5000, brand: 'visa', last4: '4242' };
    const all = await Promise.all(Array.from({ length: 6 }, () => recordGatewayPayment(db, tenantId, { type: 'customer' }, o.id, p)));
    expect(all.filter((r) => !r.duplicate)).toHaveLength(1);
    expect(new Set(all.map((r) => r.payment.id)).size).toBe(1);
    expect((await getOrder(db, tenantId, o.id))!.paidCents).toBe(5000);
  });

  it('one card charge at a time per order; a crashed charge frees the order after its lease (QA B-17)', async () => {
    const o = await createOrder(db, tenantId, actor, input(day(38)), prefs);
    const all = await Promise.all([1, 2, 3].map(() => claimChargeLock(db, tenantId, o.id)));
    expect(all.filter(Boolean)).toHaveLength(1);
    expect(await chargeInProgress(db, tenantId, o.id)).toBe(true);
    await releaseChargeLock(db, tenantId, o.id);
    expect(await chargeInProgress(db, tenantId, o.id)).toBe(false);
    expect(await claimChargeLock(db, tenantId, o.id)).toBe(true);
    await owner.db.execute(sql`update orders set charge_lock_until = now() - interval '1 second' where tenant_id = ${tenantId}::uuid and id = ${o.id}::uuid`);
    expect(await claimChargeLock(db, tenantId, o.id)).toBe(true);
  });

  it('a refund made in Stripe is recorded once and lowers what was paid (QA B-02)', async () => {
    const o = await createOrder(db, tenantId, actor, input(day(39)), prefs);
    await transitionOrder(db, tenantId, actor, o.id, 'book', prefs);
    await recordGatewayPayment(db, tenantId, { type: 'customer' }, o.id, { gateway: 'stripe', ref: `pi_refund_${run}`, amountCents: 8000, brand: 'visa', last4: '4242' });
    const r = { paymentRef: `pi_refund_${run}`, ref: `re_${run}`, amountCents: 3000, reason: 'requested by customer' };
    expect(await recordGatewayRefund(db, tenantId, r)).toMatchObject({ amountCents: 3000, gateway: 'stripe', status: 'done' });
    expect(await recordGatewayRefund(db, tenantId, r)).toBeNull();
    expect((await getOrder(db, tenantId, o.id))!.paidCents).toBe(5000);
  });

  it('three first visits at once get the same quote link (QA B-20)', async () => {
    const o = await createOrder(db, tenantId, actor, input(day(40)), prefs);
    await Promise.all([1, 2, 3].map(() => owner.client`select pg_sleep(0.05)`.then(() => app.client`select 1`)));
    const tokens = await Promise.all([1, 2, 3].map(() => withTenant(db, tenantId, (tx) => ensureOrderToken(tx, tenantId, o.id))));
    expect(new Set(tokens).size).toBe(1);
    expect(await resolveOrderToken(db, tokens[0]!)).toEqual({ tenantId, orderId: o.id });
  });

  it('a paid order’s link stops working 60 days after the event, an unpaid one does not (QA B-28)', async () => {
    const o = await createOrder(db, tenantId, actor, input(day(42)), prefs);
    const token = await withTenant(db, tenantId, (tx) => ensureOrderToken(tx, tenantId, o.id));
    const back = (d: number) => owner.db.execute(sql`update orders set event_starts_at = now() - ${`${d} days`}::interval - interval '5 hours', event_ends_at = now() - ${`${d} days`}::interval
      where tenant_id = ${tenantId}::uuid and id = ${o.id}::uuid`);
    await back(61);
    expect(await resolveOrderToken(db, token)).not.toBeNull(); // still owes money: the pay link must work
    await owner.db.execute(sql`update orders set paid_cents = total_cents where tenant_id = ${tenantId}::uuid and id = ${o.id}::uuid`);
    expect(await resolveOrderToken(db, token)).toBeNull();
    await back(10);
    expect(await resolveOrderToken(db, token)).not.toBeNull();
  });

  it('a paid order cannot be cancelled without settling the money (QA B-08)', async () => {
    const o = await createOrder(db, tenantId, actor, input(day(41)), prefs);
    await transitionOrder(db, tenantId, actor, o.id, 'book', prefs);
    await recordPayment(db, tenantId, actor, o.id, prefs, { method: 'cash', amount: 60 });
    await expect(transitionOrder(db, tenantId, actor, o.id, 'cancel', prefs)).rejects.toThrow(/Choose what happens to the \$60\.00/);
  });

  it('a double submit of the same cash payment form records it once (QA B-21)', async () => {
    const o = await createOrder(db, tenantId, actor, input(day(37)), prefs);
    await transitionOrder(db, tenantId, actor, o.id, 'book', prefs);
    const form = { method: 'cash', amount: 50, requestKey: randomUUID() };
    const [a, b] = await Promise.all([recordPayment(db, tenantId, actor, o.id, prefs, form), recordPayment(db, tenantId, actor, o.id, prefs, form)]);
    expect(a.payment.id).toBe(b.payment.id);
    expect((await getOrder(db, tenantId, o.id))!.paidCents).toBe(5000);
    // A new form is a new payment.
    await recordPayment(db, tenantId, actor, o.id, prefs, { ...form, requestKey: randomUUID() });
    expect((await getOrder(db, tenantId, o.id))!.paidCents).toBe(10000);
  });

  it('saving a card switches on auto-charge for open balances', async () => {
    const o = await createOrder(db, tenantId, actor, input(day(35)), prefs);
    await transitionOrder(db, tenantId, actor, o.id, 'book', prefs);
    await withTenant(db, tenantId, (tx) => saveCardTx(tx, tenantId, { customerId, gateway: 'stripe', gatewayCustomerId: 'cus_x', gatewayMethodId: `pm_${run}`, brand: 'visa', last4: '4242', expMonth: 12, expYear: 2030 }));
    const list = await listInvoices(db, tenantId, { filter: 'open' });
    expect(list.rows.filter((i) => i.orderId === o.id).every((i) => i.autoCharge)).toBe(true);
    expect(list.kpis.outstanding).toBeGreaterThan(0);
    await syncOrderInvoices(db, tenantId, o.id); // idempotent
    expect((await invoicesOf(o.id)).length).toBe(1);
  });
});

describe('Collect Tip', () => {
  it('a tip on its own after booking: a receipt with no amount, the order and its invoices unchanged', async () => {
    const o = await createOrder(db, tenantId, actor, input(day(36)), prefs);
    await expect(recordTip(db, tenantId, actor, o.id, prefs, { method: 'cash', tip: 20 })).rejects.toThrow(/once the order is booked/);
    await transitionOrder(db, tenantId, actor, o.id, 'book', prefs, { booking: { method: 'manual', payMethod: 'check', amount: 185.43 } });
    const before = await invoicesOf(o.id);
    const t = await recordTip(db, tenantId, actor, o.id, prefs, { method: 'venmo', tip: 25, reference: '@maria' });
    expect(t.payment).toMatchObject({ amountCents: 0, tipCents: 2500, method: 'venmo', invoiceId: null });
    const after = (await getOrder(db, tenantId, o.id))!;
    expect(after.paidCents).toBe(18543);
    expect(after.versions[0]!.action).toBe('tip');
    expect(await invoicesOf(o.id)).toEqual(before);
    // A card tip through the gateway: no amount, no invoice, no payment confirmation email.
    const g = await recordGatewayPayment(db, tenantId, actor, o.id, { gateway: 'stripe', ref: `pi_tip_${run}`, amountCents: 0, tipCents: 1500, brand: 'visa', last4: '4242' });
    expect(g.payment).toMatchObject({ amountCents: 0, tipCents: 1500, invoiceId: null });
    const mails = await owner.db.execute<{ n: number }>(sql`select count(*)::int as n from messages where tenant_id = ${tenantId}::uuid and order_id = ${o.id}::uuid and meta->>'paymentId' = ${g.payment.id}`);
    expect([...mails][0]!.n).toBe(0);
    await expect(recordTip(db, tenantId, actor, o.id, prefs, { method: 'cash', tip: 0 })).rejects.toThrow(/tip amount/);
  });
});

describe('signatures', () => {
  it('needs every policy, stores the exact text, version, IP and browser', async () => {
    const o = await createOrder(db, tenantId, actor, input(day(36)), prefs);
    const base = { typedName: 'Maria Gonzalez', consent: true as const, waiverAccepted: true };
    await expect(signAgreement(db, tenantId, o.id, { ...base, policies: { weather: true } }, { ip: '1.2.3.4', userAgent: 'test' })).rejects.toThrow(/Setup & electricity/);
    // The quote page also sends its own marker (__waiverChosen); only real policies are recorded.
    await signAgreement(db, tenantId, o.id, { ...base, policies: { weather: true, setup: true, supervise: true, __waiverChosen: true } }, { ip: '1.2.3.4', userAgent: 'test' });
    const s = await latestSignature(db, tenantId, o.id);
    expect(s).toMatchObject({ typedName: 'Maria Gonzalez', agreementVersion: '2026-10', ip: '1.2.3.4', waiverAccepted: true });
    expect(s!.agreementText).toContain('Terms of rental');
    expect(Object.keys(s!.policies as object).sort()).toEqual(['setup', 'supervise', 'weather']);
  });
});
