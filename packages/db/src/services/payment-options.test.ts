/**
 * Payment methods and customer promises (payment plan, release 1), against the real database as the
 * restricted runtime role: presets, switches, limits, one workspace never seeing another's methods,
 * and a promise that clears itself when staff record the money.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { sql } from 'drizzle-orm';
import { orderSchema, parsePreferences, productSchema } from '@rental/core';
import { customerSchema } from '@rental/kernel';
import '@rental/platform-db/env';
import { createDb } from '../client';
import { tenants, users } from '../schema';
import { createProduct } from './catalog';
import { createCustomer } from '@rental/platform';
import { listLocations } from './locations';
import { createOrder, getOrder, recordPayment, transitionOrder } from './orders';
import { setupOrganization } from './organizations';
import {
  applyPaymentPreset, customerPaymentOptions, deletePaymentOption, listPaymentOptions, pendingPromise, promisePayment, reorderPaymentOptions, savePaymentOption,
} from './payment-options';

const app = createDb(process.env.DATABASE_URL!, { max: 4 });
const owner = createDb(process.env.DATABASE_URL_OWNER!, { max: 2 });
const db = app.db;
const run = randomUUID().slice(0, 8);
const actor = { type: 'user' as const, userId: `pm-${run}` };
const prefs = parsePreferences({});
let tenantId = '';
let otherId = '';
let locationId = '';
let orderId = '';

const org = (slug: string, name: string) => setupOrganization(db, { userId: actor.userId! }, {
  slug, name, location: { name: 'Austin', code: 'AUS', address: { line1: '700 Congress Ave', city: 'Austin', country: 'US', lat: 30.2692, lng: -97.7428 } },
});

beforeAll(async () => {
  await owner.db.insert(users).values({ id: actor.userId!, name: 'PM Owner', email: `pm-${run}@example.test` });
  tenantId = (await org(`pm-${run}`, 'PM Rentals')).id;
  otherId = (await org(`pm2-${run}`, 'Other Rentals')).id;
  locationId = (await listLocations(db, tenantId))[0]!.id;
  const castle = await createProduct(db, tenantId, actor, productSchema.parse({ name: 'Castle', priceStaffed: 300, baseHours: 4, inventory: { [locationId]: { owned: 2 } } }));
  const customer = await createCustomer(db, tenantId, actor, customerSchema.parse({ firstName: 'Pat', lastName: 'Lee', email: `pat-${run}@example.test`, phone: '512-555-0101', address: { country: 'US' } }));
  const o = await createOrder(db, tenantId, actor, orderSchema.parse({
    customerId: customer.id, locationId, startsAt: new Date(Date.UTC(2027, 5, 5, 16)), endsAt: new Date(Date.UTC(2027, 5, 5, 21)),
    eventAddress: { line1: '1100 Congress Ave', city: 'Austin', country: 'US', lat: 30.2747, lng: -97.7404 },
    lines: [{ productId: castle.id, quantity: 1, serviceMode: 'staffed' }],
  }), prefs);
  orderId = o.id;
});

afterAll(async () => {
  for (const id of [tenantId, otherId]) {
    await owner.db.execute(sql`delete from audit_log where tenant_id = ${id}::uuid`);
    await owner.db.delete(tenants).where(sql`${tenants.id} = ${id}::uuid`);
  }
  await owner.db.delete(users).where(sql`${users.id} = ${actor.userId}`);
  await app.client.end();
  await owner.client.end();
});

describe('payment methods', () => {
  it('a preset adds the methods; ones needing the owner\'s details start switched off with suggested text', async () => {
    const r = await applyPaymentPreset(db, tenantId, actor, 'everything');
    expect(r.added).toEqual(['zelle', 'venmo', 'cash', 'check', 'pay_driver']);
    const rows = await listPaymentOptions(db, tenantId);
    expect(Object.fromEntries(rows.map((m) => [m.kind, m.enabled]))).toEqual({ zelle: false, venmo: false, cash: true, check: true, pay_driver: true });
    expect(rows.find((m) => m.kind === 'zelle')!.instructions).toMatch(/\[your Zelle/);
    // Nothing half-filled reaches a customer.
    expect((await customerPaymentOptions(db, tenantId, locationId, 10000, 'deposit')).map((m) => m.kind)).toEqual(['cash', 'check', 'pay_driver']);
  });

  it('applying a preset again changes nothing, and never overwrites what the owner edited', async () => {
    const cash = (await listPaymentOptions(db, tenantId)).find((m) => m.kind === 'cash')!;
    await savePaymentOption(db, tenantId, actor, { id: cash.id, kind: 'cash', label: 'Cash on the day', enabled: true, instructions: 'Cash to the driver.' });
    expect((await applyPaymentPreset(db, tenantId, actor, 'everything')).added).toEqual([]);
    expect((await listPaymentOptions(db, tenantId)).find((m) => m.kind === 'cash')).toMatchObject({ label: 'Cash on the day', instructions: 'Cash to the driver.' });
  });

  it('refuses to switch on a method that still has bracketed placeholder text, or no details', async () => {
    const zelle = (await listPaymentOptions(db, tenantId)).find((m) => m.kind === 'zelle')!;
    await expect(savePaymentOption(db, tenantId, actor, { id: zelle.id, kind: 'zelle', label: 'Zelle', enabled: true, instructions: zelle.instructions ?? '' })).rejects.toThrow(/Replace the/);
    await expect(savePaymentOption(db, tenantId, actor, { id: zelle.id, kind: 'zelle', label: 'Zelle', enabled: true })).rejects.toThrow(/Add the details/);
    await savePaymentOption(db, tenantId, actor, { id: zelle.id, kind: 'zelle', label: 'Zelle', enabled: true, instructions: 'Send {amount} by Zelle to pay@pmrentals.test. Put {order} in the note.' });
    expect((await customerPaymentOptions(db, tenantId, locationId, 10000, 'deposit')).map((m) => m.kind)).toContain('zelle');
  });

  it('one method per kind per place, with a plain message', async () => {
    await expect(savePaymentOption(db, tenantId, actor, { kind: 'zelle', label: 'Zelle 2', enabled: false })).rejects.toThrow(/already set up/);
  });

  it('limits and "applies to" decide who sees a method', async () => {
    const venmo = (await listPaymentOptions(db, tenantId)).find((m) => m.kind === 'venmo')!;
    await savePaymentOption(db, tenantId, actor, { id: venmo.id, kind: 'venmo', label: 'Venmo', enabled: true, instructions: 'Send {amount} to @pmrentals', maxAmount: 200, appliesTo: 'deposit' });
    const kinds = async (cents: number, stage: 'deposit' | 'balance') => (await customerPaymentOptions(db, tenantId, locationId, cents, stage)).map((m) => m.kind);
    expect(await kinds(15000, 'deposit')).toContain('venmo');
    expect(await kinds(25000, 'deposit')).not.toContain('venmo'); // over the $200 limit
    expect(await kinds(15000, 'balance')).not.toContain('venmo'); // deposit only
  });

  it('the owner can reorder and remove methods', async () => {
    const rows = await listPaymentOptions(db, tenantId);
    await reorderPaymentOptions(db, tenantId, [...rows].reverse().map((m) => m.id));
    expect((await listPaymentOptions(db, tenantId)).map((m) => m.kind)).toEqual([...rows].reverse().map((m) => m.kind));
    await deletePaymentOption(db, tenantId, actor, rows.find((m) => m.kind === 'check')!.id);
    expect((await listPaymentOptions(db, tenantId)).map((m) => m.kind)).not.toContain('check');
  });

  it('another workspace never sees these methods', async () => {
    expect(await listPaymentOptions(db, otherId)).toEqual([]);
    expect(await customerPaymentOptions(db, otherId, null, 10000, 'deposit')).toEqual([]);
  });
});

describe('customer promises', () => {
  it('a customer picks Zelle: the office is told, nothing is marked paid, and a second choice replaces the first', async () => {
    const zelle = (await listPaymentOptions(db, tenantId)).find((m) => m.kind === 'zelle')!;
    const p1 = await promisePayment(db, tenantId, { type: 'customer' }, orderId, { methodId: zelle.id, plan: 'deposit', amountCents: 9000 });
    expect(p1).toMatchObject({ kind: 'zelle', status: 'pending', amountCents: 9000 });
    const driver = (await listPaymentOptions(db, tenantId)).find((m) => m.kind === 'pay_driver')!;
    const p2 = await promisePayment(db, tenantId, { type: 'customer' }, orderId, { methodId: driver.id, plan: 'full', amountCents: 30000 });
    expect((await pendingPromise(db, tenantId, orderId))!.id).toBe(p2.id);
  });

  it('refuses a method that is off, over its limit, or from another workspace', async () => {
    const rows = await listPaymentOptions(db, tenantId);
    const venmo = rows.find((m) => m.kind === 'venmo')!; // limit $200, deposit only
    await expect(promisePayment(db, tenantId, { type: 'customer' }, orderId, { methodId: venmo.id, plan: 'full', amountCents: 30000 })).rejects.toThrow(/not available/);
    await expect(promisePayment(db, tenantId, { type: 'customer' }, orderId, { methodId: randomUUID(), plan: 'deposit', amountCents: 9000 })).rejects.toThrow(/not available/);
  });

  it('recording the money clears the promise; a smaller payment leaves the rest promised', async () => {
    await recordPayment(db, tenantId, actor, orderId, prefs, { method: 'cash', amount: 100, receipt: false });
    expect((await pendingPromise(db, tenantId, orderId))!.amountCents).toBe(20000);
    await recordPayment(db, tenantId, actor, orderId, prefs, { method: 'cash', amount: 200, receipt: false });
    expect(await pendingPromise(db, tenantId, orderId)).toBeNull();
  });

  it('Cash App can be recorded by staff', async () => {
    const r = await recordPayment(db, tenantId, actor, orderId, prefs, { method: 'cash_app', amount: 5, receipt: false });
    expect(r.payment.method).toBe('cash_app');
  });
});

describe('QA fixes (2 Dec)', () => {
  it('JG-03: two "collect the full due" payments at the same moment: exactly one is recorded', async () => {
    const o = (await getOrder(db, tenantId, orderId))!;
    const due = (o.totalCents - o.paidCents) / 100;
    const res = await Promise.allSettled([1, 2].map(() => recordPayment(db, tenantId, actor, orderId, prefs, { method: 'cash', amount: due, capToDue: true, receipt: false })));
    expect(res.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const after = (await getOrder(db, tenantId, orderId))!;
    expect(after.paidCents).toBe(after.totalCents);
  });

  it('JG-08: a promise can never be for more than the order owes', async () => {
    const o2 = await createOrder(db, tenantId, actor, orderSchema.parse({
      customerId: (await getOrder(db, tenantId, orderId))!.customerId, locationId, startsAt: new Date(Date.UTC(2027, 5, 9, 16)), endsAt: new Date(Date.UTC(2027, 5, 9, 21)),
      eventAddress: { line1: '1100 Congress Ave', city: 'Austin', country: 'US', lat: 30.2747, lng: -97.7404 }, lines: [{ name: 'Extra', quantity: 1, serviceMode: 'staffed', overridePrice: 50 }],
    }), prefs);
    const cash = (await listPaymentOptions(db, tenantId)).find((m) => m.kind === 'cash')!;
    await expect(promisePayment(db, tenantId, { type: 'customer' }, o2.id, { methodId: cash.id, plan: 'full', amountCents: o2.totalCents + 1 })).rejects.toThrow(/more than this order still owes/);
  });
});

describe('QA fixes (3 Dec)', () => {
  it('AM-B05: booking with a payment settles the promise too, so the staff note shows what is really left', async () => {
    const o = await createOrder(db, tenantId, actor, orderSchema.parse({
      customerId: (await getOrder(db, tenantId, orderId))!.customerId, locationId, startsAt: new Date(Date.UTC(2027, 5, 11, 16)), endsAt: new Date(Date.UTC(2027, 5, 11, 21)),
      eventAddress: { line1: '1100 Congress Ave', city: 'Austin', country: 'US', lat: 30.2747, lng: -97.7404 }, lines: [{ name: 'Tent', quantity: 1, serviceMode: 'staffed', overridePrice: 100 }],
    }), prefs);
    const cash = (await listPaymentOptions(db, tenantId)).find((m) => m.kind === 'cash')!;
    await promisePayment(db, tenantId, { type: 'customer' }, o.id, { methodId: cash.id, plan: 'deposit', amountCents: o.depositDueCents });
    await transitionOrder(db, tenantId, actor, o.id, 'book', prefs, { booking: { method: 'manual', payMethod: 'cash', amount: 5 } });
    expect((await pendingPromise(db, tenantId, o.id))!.amountCents).toBe(o.depositDueCents - 500);
    await recordPayment(db, tenantId, actor, o.id, prefs, { method: 'cash', amount: (o.depositDueCents - 500) / 100, receipt: false });
    expect(await pendingPromise(db, tenantId, o.id)).toBeNull();
  });
});
