/**
 * Gift cards (payment plan, release 4) against the real database as the restricted runtime role: issuing,
 * looking up, redeeming as a payment (balance and order move together), partial use, two redemptions at the
 * same moment never overspending, cancelled and expired cards, and one workspace never seeing another's cards.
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
import { giftCardBalance, issueGiftCard, listGiftCards, normalizeGiftCode, redeemGiftCard, voidGiftCard } from './gift-cards';
import { listLocations } from './locations';
import { cancelOrder, createOrder, getOrder } from './orders';
import { setupOrganization } from './organizations';

const app = createDb(process.env.DATABASE_URL!, { max: 6 });
const owner = createDb(process.env.DATABASE_URL_OWNER!, { max: 2 });
const db = app.db;
const run = randomUUID().slice(0, 8);
const actor = { type: 'user' as const, userId: `gc-${run}` };
const prefs = parsePreferences({});
let tenantId = '';
let otherId = '';
let locationId = '';
let castleId = '';
let customerId = '';

const org = (slug: string) => setupOrganization(db, { userId: actor.userId! }, {
  slug, name: `GC ${slug}`, location: { name: 'Austin', code: 'AUS', address: { line1: '700 Congress Ave', city: 'Austin', country: 'US', lat: 30.2692, lng: -97.7428 } },
});
const newOrder = async (day: number) => (await createOrder(db, tenantId, actor, orderSchema.parse({
  customerId, locationId, startsAt: new Date(Date.UTC(2027, 7, day, 16)), endsAt: new Date(Date.UTC(2027, 7, day, 21)),
  eventAddress: { line1: '1100 Congress Ave', city: 'Austin', country: 'US', lat: 30.2747, lng: -97.7404 },
  lines: [{ productId: castleId, quantity: 1, serviceMode: 'staffed' }],
}), prefs));

beforeAll(async () => {
  await owner.db.insert(users).values({ id: actor.userId!, name: 'GC Owner', email: `gc-${run}@example.test` });
  tenantId = (await org(`gc-${run}`)).id;
  otherId = (await org(`gc2-${run}`)).id;
  locationId = (await listLocations(db, tenantId))[0]!.id;
  castleId = (await createProduct(db, tenantId, actor, productSchema.parse({ name: 'Castle', priceStaffed: 300, baseHours: 4, inventory: { [locationId]: { owned: 9 } } }))).id;
  customerId = (await createCustomer(db, tenantId, actor, customerSchema.parse({ firstName: 'Gia', lastName: 'Cole', email: `gia-${run}@example.test`, phone: '512-555-0199', address: { country: 'US' } }))).id;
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

describe('gift cards', () => {
  it('codes are easy to read out and forgiving to type', () => {
    expect(normalizeGiftCode('gc-abcd-2345')).toBe('GC-ABCD-2345');
    expect(normalizeGiftCode('abcd 2345')).toBe('GC-ABCD-2345');
    expect(normalizeGiftCode('nope')).toBeNull();
  });

  it('issues a card with a readable code and its full balance', async () => {
    const c = await issueGiftCard(db, tenantId, actor, { amount: 50, recipientName: 'Sam', paidBy: 'cash' });
    expect(c.code).toMatch(/^GC-[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}$/);
    expect(c).toMatchObject({ initialCents: 5000, balanceCents: 5000, paidBy: 'cash' });
    expect(await giftCardBalance(db, tenantId, c.code.toLowerCase())).toEqual({ code: c.code, balanceCents: 5000, problem: null });
  });

  it('redeeming records a "Gift card" payment and lowers the balance by the same amount', async () => {
    const card = await issueGiftCard(db, tenantId, actor, { amount: 100, paidBy: 'card' });
    const o = await newOrder(5);
    const r = await redeemGiftCard(db, tenantId, actor, o.id, prefs, { code: card.code, receipt: false });
    expect(r).toMatchObject({ usedCents: 10000, balanceCents: 0 });
    expect(r.payment).toMatchObject({ method: 'gift_card', amountCents: 10000, reference: card.code });
    expect((await getOrder(db, tenantId, o.id))!.paidCents).toBe(10000);
    await expect(redeemGiftCard(db, tenantId, actor, o.id, prefs, { code: card.code })).rejects.toThrow(/no balance left/);
  });

  it('a card bigger than the bill keeps its remaining balance', async () => {
    const card = await issueGiftCard(db, tenantId, actor, { amount: 1000, paidBy: 'cash' });
    const o = await newOrder(6);
    const r = await redeemGiftCard(db, tenantId, actor, o.id, prefs, { code: card.code, receipt: false });
    expect(r.usedCents).toBe(o.totalCents);
    expect(r.balanceCents).toBe(100000 - o.totalCents);
  });

  it('two redemptions at the same moment never spend more than the balance', async () => {
    const card = await issueGiftCard(db, tenantId, actor, { amount: 200, paidBy: 'cash' });
    const [a, b] = await Promise.all([newOrder(7), newOrder(8)]);
    const results = await Promise.allSettled([a, b].map((o) => redeemGiftCard(db, tenantId, actor, o.id, prefs, { code: card.code, receipt: false })));
    const used = results.filter((x) => x.status === 'fulfilled').reduce((s, x) => s + (x as PromiseFulfilledResult<{ usedCents: number }>).value.usedCents, 0);
    expect(used).toBe(20000);
    expect((await giftCardBalance(db, tenantId, card.code))!.balanceCents).toBe(0);
  });

  it('cancelled and expired cards cannot be used', async () => {
    const o = await newOrder(9);
    const v = await issueGiftCard(db, tenantId, actor, { amount: 20, paidBy: 'free' });
    await voidGiftCard(db, tenantId, actor, v.id);
    await expect(redeemGiftCard(db, tenantId, actor, o.id, prefs, { code: v.code })).rejects.toThrow(/cancelled/);
    const e = await issueGiftCard(db, tenantId, actor, { amount: 20, paidBy: 'cash' });
    await owner.db.execute(sql`update gift_cards set valid_until = '2020-01-01' where id = ${e.id}::uuid`);
    await expect(redeemGiftCard(db, tenantId, actor, o.id, prefs, { code: e.code })).rejects.toThrow(/expired/);
    await expect(redeemGiftCard(db, tenantId, actor, o.id, prefs, { code: 'GC-ZZZZ-ZZZZ' })).rejects.toThrow(/No gift card/);
  });

  it('another workspace can neither see nor use these cards', async () => {
    const card = (await listGiftCards(db, tenantId))[0]!;
    expect(await listGiftCards(db, otherId)).toEqual([]);
    expect(await giftCardBalance(db, otherId, card.code)).toBeNull();
  });
});

describe('gift cards: QA fixes (2 Dec)', () => {
  it('JG-02: cancelling an order paid by gift card puts the money back on the card, not out as cash', async () => {
    const card = await issueGiftCard(db, tenantId, actor, { amount: 100, paidBy: 'cash' });
    const o = await newOrder(12);
    const r = await redeemGiftCard(db, tenantId, actor, o.id, prefs, { code: card.code, receipt: false });
    expect((await giftCardBalance(db, tenantId, card.code))!.balanceCents).toBe(10000 - r.usedCents);
    const c = await cancelOrder(db, tenantId, actor, o.id, prefs, { reason: 'Customer changed plans', outcome: 'refund', amount: r.usedCents / 100, notifyCustomer: false });
    expect(c.refunds[0]).toMatchObject({ method: 'gift_card', amountCents: r.usedCents });
    expect((await giftCardBalance(db, tenantId, card.code))!.balanceCents).toBe(10000);
  });

  it('JG-09: no past "use by" date and no fractions of a cent', async () => {
    await expect(issueGiftCard(db, tenantId, actor, { amount: 20, paidBy: 'cash', validUntil: '2020-01-01' })).rejects.toThrow(/in the past/);
    await expect(issueGiftCard(db, tenantId, actor, { amount: 49.999, paidBy: 'cash' })).rejects.toThrow();
  });
});
