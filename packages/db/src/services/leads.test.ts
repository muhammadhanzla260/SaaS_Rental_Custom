/**
 * Leads board: every customer lands in the column their latest order says, by itself, as the order moves
 * (new -> quote sent -> booked -> completed, or cancelled with a refund, rain check or nothing).
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { sql } from 'drizzle-orm';
import { leadStage, orderSchema, parsePreferences, productSchema, wallTimeToUtc, warehouseStepSchema } from '@rental/core';
import { customerSchema } from '@rental/kernel';
import { createCustomer } from '@rental/platform';
import '@rental/platform-db/env';
import { createDb, setLocationScope } from '../client';
import { tenants, users } from '../schema';
import { createLocation, listLocations } from './locations';
import { createProduct } from './catalog';
import { cancelOrder, createOrder, getOrder, transitionOrder } from './orders';
import { setupOrganization } from './organizations';
import { listLeads } from './leads';

const app = createDb(process.env.DATABASE_URL!, { max: 4 });
const owner = createDb(process.env.DATABASE_URL_OWNER!, { max: 2 });
const db = app.db;
const run = randomUUID().slice(0, 8);
const actor = { type: 'user' as const, userId: `leads-${run}` };
const prefs = parsePreferences({});
let tenantId = '';
let otherTenantId = '';
let locationId = '';
let castleId = '';

const day = (offsetDays: number) => new Date(Date.now() + offsetDays * 86_400_000).toISOString().slice(0, 10);
const at = (date: string, time: string) => wallTimeToUtc(date, time, 'America/Chicago');
const customer = async (firstName: string, t = tenantId) =>
  (await createCustomer(db, t, actor, customerSchema.parse({ firstName, lastName: run, email: `${firstName.toLowerCase()}-${run}@example.test`, address: { country: 'US' } }))).id;
const order = (customerId: string, offset: number) => createOrder(db, tenantId, actor, orderSchema.parse({
  customerId, locationId, startsAt: at(day(offset), '13:00'), endsAt: at(day(offset), '18:00'),
  eventAddress: { line1: '1100 Congress Ave', city: 'Austin', country: 'US' }, eventMiles: 5,
  lines: [{ productId: castleId, quantity: 1 }],
}), prefs);
const book = async (id: string) => {
  const o = (await getOrder(db, tenantId, id))!;
  await transitionOrder(db, tenantId, actor, id, 'book', prefs, { booking: { method: 'manual', payMethod: 'check', amount: o.depositDueCents / 100 } });
  return (await getOrder(db, tenantId, id))!;
};
const stageOf = (board: Awaited<ReturnType<typeof listLeads>>, name: string) =>
  Object.entries(board.columns).find(([, c]) => c.cards.some((x) => x.name.startsWith(`${name} `)))?.[0];

const ids: Record<string, string> = {};

beforeAll(async () => {
  await owner.db.insert(users).values({ id: actor.userId!, name: 'Leads Owner', email: `leads-${run}@example.test` });
  const t = await setupOrganization(db, { userId: actor.userId! }, {
    slug: `leads-${run}`, name: 'Leads Rentals',
    location: { name: 'Austin', code: 'AUS', address: { line1: '700 Congress Ave', city: 'Austin', country: 'US', lat: 30.27, lng: -97.74 } },
    taxPercent: 8.25,
  });
  tenantId = t.id;
  otherTenantId = (await setupOrganization(db, { userId: actor.userId! }, {
    slug: `leads-b-${run}`, name: 'Other Rentals',
    location: { name: 'Dallas', code: 'DAL', address: { line1: '1 Main St', city: 'Dallas', country: 'US', lat: 32.78, lng: -96.8 } },
    taxPercent: 8.25,
  })).id;
  locationId = (await listLocations(db, tenantId))[0]!.id;
  castleId = (await createProduct(db, tenantId, actor, productSchema.parse({ name: 'Castle', priceStaffed: 225, baseHours: 4, inventory: { [locationId]: { owned: 20 } } }))).id;

  ids.nova = await customer('Nova'); // no order
  ids.dana = await customer('Dana'); // draft
  await order(ids.dana, 30);
  ids.quinn = await customer('Quinn'); // quote sent
  const q = await order(ids.quinn, 31);
  await transitionOrder(db, tenantId, actor, q.id, 'send_quote', prefs);
  ids.bella = await customer('Bella'); // booked with deposit
  await book((await order(ids.bella, 32)).id);
  ids.rain = await customer('Rainy'); // cancelled -> rain check
  const r = await book((await order(ids.rain, 33)).id);
  await cancelOrder(db, tenantId, actor, r.id, prefs, { reason: 'Weather', outcome: 'rain_check', amount: r.paidCents / 100, validUntil: day(200) });
  ids.refund = await customer('Refundo'); // cancelled -> refund
  const f = await book((await order(ids.refund, 34)).id);
  await cancelOrder(db, tenantId, actor, f.id, prefs, { reason: 'Other', outcome: 'refund', amount: f.paidCents / 100 });
  ids.gone = await customer('Gone'); // quote cancelled, nothing paid
  const g = await order(ids.gone, 35);
  await transitionOrder(db, tenantId, actor, g.id, 'cancel', prefs);
  await customer('Stranger', otherTenantId); // another workspace
});

afterAll(async () => {
  for (const t of [tenantId, otherTenantId]) {
    await owner.db.execute(sql`delete from audit_log where tenant_id = ${t}::uuid`);
    await owner.db.delete(tenants).where(sql`${tenants.id} = ${t}::uuid`);
  }
  await owner.db.delete(users).where(sql`${users.id} = ${actor.userId}`);
  await app.client.end();
  await owner.client.end();
});

describe('leads board', () => {
  it('puts every customer in the column their latest order says', async () => {
    const board = await listLeads(db, tenantId);
    expect(stageOf(board, 'Nova')).toBe('new');
    expect(stageOf(board, 'Dana')).toBe('new');
    expect(stageOf(board, 'Quinn')).toBe('quote_sent');
    expect(stageOf(board, 'Bella')).toBe('booked');
    expect(stageOf(board, 'Rainy')).toBe('rain_check');
    expect(stageOf(board, 'Refundo')).toBe('refunded');
    expect(stageOf(board, 'Gone')).toBe('cancelled');
    // The board's SQL and core leadStage are the same rule.
    for (const col of Object.values(board.columns)) {
      for (const card of col.cards) expect(leadStage(card.order)).toBe(card.stage);
    }
    expect(board.columns.booked.cards.find((c) => c.name.startsWith('Bella '))?.order?.paidCents).toBeGreaterThan(0);
    expect(board.columns.new.total).toBe(2);
  });

  it('moves a card by itself when the order moves', async () => {
    const q = await order(ids.nova!, 40);
    expect(stageOf(await listLeads(db, tenantId), 'Nova')).toBe('new');
    await transitionOrder(db, tenantId, actor, q.id, 'send_quote', prefs);
    expect(stageOf(await listLeads(db, tenantId), 'Nova')).toBe('quote_sent');
    await book(q.id);
    expect(stageOf(await listLeads(db, tenantId), 'Nova')).toBe('booked');
  });

  it('a returning customer follows their newest order', async () => {
    await order(ids.bella!, 60); // a new draft after a past booking
    expect(stageOf(await listLeads(db, tenantId), 'Bella')).toBe('new');
  });

  it('a member limited to some locations never sees a customer of another location as new (QA QM-LB-01)', async () => {
    const dallas = (await createLocation(db, tenantId, actor, warehouseStepSchema.shape.location.parse({
      name: 'Dallas', code: 'DAL', isActive: true, isPrimary: false, address: { line1: '1 Elm St', city: 'Dallas', country: 'US', lat: 32.78, lng: -96.8 },
    }), 8.25)).id;
    const tentId = (await createProduct(db, tenantId, actor, productSchema.parse({ name: 'Tent', priceStaffed: 300, baseHours: 4, inventory: { [dallas]: { owned: 5 } } }))).id;
    const far = await customer('Faraway');
    await createOrder(db, tenantId, actor, orderSchema.parse({
      customerId: far, locationId: dallas, startsAt: at(day(50), '13:00'), endsAt: at(day(50), '18:00'),
      eventAddress: { line1: '1 Elm St', city: 'Dallas', country: 'US' }, eventMiles: 5, lines: [{ productId: tentId, quantity: 1 }],
    }), prefs);
    await customer('Lonely'); // no order at all
    const names = (b: Awaited<ReturnType<typeof listLeads>>) => Object.values(b.columns).flatMap((c) => c.cards).map((c) => c.name);
    try {
      setLocationScope(() => [locationId]); // Austin only
      const austinOnly = names(await listLeads(db, tenantId));
      expect(austinOnly).not.toContain(`Faraway ${run}`); // their only order is in Dallas
      expect(austinOnly).not.toContain(`Lonely ${run}`); // order-less customers are not guessed for a limited member
      expect(austinOnly).toContain(`Quinn ${run}`); // Austin orders still show
    } finally {
      setLocationScope(() => null);
    }
    const everyone = await listLeads(db, tenantId);
    expect(stageOf(everyone, 'Faraway')).toBe('new');
    expect(stageOf(everyone, 'Lonely')).toBe('new');
  });

  it('searches by name, email or order number, and never shows another workspace', async () => {
    const byName = await listLeads(db, tenantId, { search: 'Quinn' });
    expect(Object.values(byName.columns).flatMap((c) => c.cards).map((c) => c.name)).toEqual([`Quinn ${run}`]);
    const number = (await listLeads(db, tenantId)).columns.quote_sent.cards.find((c) => c.name.startsWith('Quinn '))!.order!.number;
    expect(Object.values((await listLeads(db, tenantId, { search: number })).columns).flatMap((c) => c.cards).some((c) => c.name.startsWith('Quinn '))).toBe(true);
    expect(Object.values((await listLeads(db, tenantId, { search: '100%_' })).columns).flatMap((c) => c.cards)).toHaveLength(0);
    const all = Object.values((await listLeads(db, tenantId)).columns).flatMap((c) => c.cards);
    expect(all.some((c) => c.name.startsWith('Stranger '))).toBe(false);
  });
});
