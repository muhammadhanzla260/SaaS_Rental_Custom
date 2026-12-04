/**
 * Gift cards (payment plan, release 4). The owner issues a card; the customer (on the quote page) or staff (on
 * the order) redeem it. Redeeming locks the card and the order together and records a "Gift card" payment, so a
 * balance can never be spent twice, and everything a payment does (invoices, receipt, the customer's promise)
 * happens as usual.
 */
import { randomInt } from 'node:crypto';
import { and, desc, eq, sql } from 'drizzle-orm';
import { giftCardSchema, toCents, utcToWallTime, type GiftCardInput, type TenantPreferences } from '@rental/core';
import { withTenant, type Db, type Tx } from '../client';
import { giftCardRedemptions, giftCards, locations, orders, type GiftCardRow } from '../schema';
import { audit, type Actor } from './audit';
import { OrgError } from './errors';
import { recordPaymentInTx } from './orders';

// No 0/O or 1/I: codes are read out over the phone.
const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const part = () => Array.from({ length: 4 }, () => ALPHABET[randomInt(ALPHABET.length)]).join('');
export const normalizeGiftCode = (raw: string) => {
  const s = raw.toUpperCase().replace(/[^A-Z0-9]/g, '');
  const body = s.startsWith('GC') ? s.slice(2) : s;
  return body.length === 8 ? `GC-${body.slice(0, 4)}-${body.slice(4)}` : null;
};

export async function issueGiftCard(db: Db, tenantId: string, actor: Actor, raw: GiftCardInput) {
  const v = giftCardSchema.parse(raw);
  if (v.validUntil && v.validUntil < new Date().toISOString().slice(0, 10)) throw new OrgError('The "use by" date is in the past.', 'invalid');
  return withTenant(db, tenantId, async (tx) => {
    for (let attempt = 0; attempt < 5; attempt++) {
      const code = `GC-${part()}-${part()}`;
      const [clash] = await tx.select({ id: giftCards.id }).from(giftCards).where(and(eq(giftCards.tenantId, tenantId), eq(giftCards.code, code))).limit(1);
      if (clash) continue;
      const cents = toCents(v.amount);
      const [row] = await tx.insert(giftCards).values({
        tenantId, code, initialCents: cents, balanceCents: cents, recipientName: v.recipientName ?? null, recipientEmail: v.recipientEmail ?? null,
        note: v.note ?? null, paidBy: v.paidBy, validUntil: v.validUntil, createdByUserId: actor.userId ?? null,
      }).returning();
      await audit(tx, tenantId, actor, { type: 'gift_card', id: row!.id }, 'gift_card.issued', { code, cents, paidBy: v.paidBy });
      return row!;
    }
    throw new OrgError('Could not create a unique code. Try again.', 'conflict');
  });
}

export function listGiftCards(db: Db, tenantId: string, limit = 200) {
  return withTenant(db, tenantId, (tx) => tx.select().from(giftCards).orderBy(desc(giftCards.createdAt)).limit(limit));
}

/** Totals over every card (the list shows only the newest): active cards, what customers can still spend, cards issued. */
export function giftCardTotals(db: Db, tenantId: string, today = new Date().toISOString().slice(0, 10)) {
  return withTenant(db, tenantId, async (tx) => {
    const [r] = (await tx.execute(sql`select count(*)::int as issued,
        count(*) filter (where voided_at is null and (valid_until is null or valid_until >= ${today}::date) and balance_cents > 0)::int as active,
        coalesce(sum(balance_cents) filter (where voided_at is null and (valid_until is null or valid_until >= ${today}::date)), 0)::bigint as outstanding
      from gift_cards where tenant_id = ${tenantId}::uuid`)) as unknown as [{ issued: number; active: number; outstanding: string }];
    return { issued: Number(r!.issued), active: Number(r!.active), outstandingCents: Number(r!.outstanding) };
  });
}

export function voidGiftCard(db: Db, tenantId: string, actor: Actor, id: string) {
  return withTenant(db, tenantId, async (tx) => {
    const [row] = await tx.update(giftCards).set({ voidedAt: new Date() }).where(and(eq(giftCards.tenantId, tenantId), eq(giftCards.id, id), sql`${giftCards.voidedAt} is null`)).returning();
    if (row) await audit(tx, tenantId, actor, { type: 'gift_card', id }, 'gift_card.voided', { code: row.code, balance: row.balanceCents });
    return row ?? null;
  });
}

/** Why a card cannot be used today, in plain words; null when it can. */
function problem(c: GiftCardRow, today: string) {
  if (c.voidedAt) return 'This gift card was cancelled.';
  if (c.validUntil && c.validUntil < today) return 'This gift card has expired.';
  if (c.balanceCents <= 0) return 'This gift card has no balance left.';
  return null;
}

/** Look a card up by its code: balance and whether it can be used. */
export function giftCardBalance(db: Db, tenantId: string, rawCode: string, today = new Date().toISOString().slice(0, 10)) {
  const code = normalizeGiftCode(rawCode);
  if (!code) return Promise.resolve(null);
  return withTenant(db, tenantId, async (tx) => {
    const [c] = await tx.select().from(giftCards).where(and(eq(giftCards.tenantId, tenantId), eq(giftCards.code, code))).limit(1);
    return c ? { code: c.code, balanceCents: c.balanceCents, problem: problem(c, today) } : null;
  });
}

/**
 * Use a gift card on an order: as much of its balance as the order still owes (or `maxCents` if given).
 * The card and the order are locked together, so two redemptions at once can never overspend it.
 */
export function redeemGiftCard(
  db: Db, tenantId: string, actor: Actor, orderId: string, prefs: TenantPreferences, p: { code: string; maxCents?: number; receipt?: boolean },
) {
  const code = normalizeGiftCode(p.code);
  if (!code) return Promise.reject(new OrgError('Check the code: it looks like GC-ABCD-2345.', 'invalid'));
  return withTenant(db, tenantId, async (tx) => {
    const [order] = await tx.select().from(orders).where(and(eq(orders.tenantId, tenantId), eq(orders.id, orderId))).for('update').limit(1);
    if (!order) throw new OrgError('Order not found.', 'not_found');
    if (order.status === 'cancelled') throw new OrgError('This order is cancelled.', 'invalid');
    const [card] = await tx.select().from(giftCards).where(and(eq(giftCards.tenantId, tenantId), eq(giftCards.code, code))).for('update').limit(1);
    if (!card) throw new OrgError('No gift card with that code.', 'not_found');
    const [loc] = await tx.select({ tz: locations.timezone }).from(locations).where(and(eq(locations.tenantId, tenantId), eq(locations.id, order.locationId))).limit(1);
    const why = problem(card, utcToWallTime(new Date(), loc?.tz || 'UTC').date);
    if (why) throw new OrgError(why, 'invalid');
    const owed = Math.max(0, order.totalCents - order.paidCents);
    const cents = Math.min(card.balanceCents, owed, p.maxCents ?? Number.MAX_SAFE_INTEGER);
    if (cents <= 0) throw new OrgError('Nothing is owed on this order.', 'invalid');
    const r = await recordPaymentInTx(tx, tenantId, actor, orderId, prefs, { method: 'gift_card', amount: cents / 100, reference: card.code, receipt: p.receipt });
    await tx.update(giftCards).set({ balanceCents: card.balanceCents - cents }).where(and(eq(giftCards.tenantId, tenantId), eq(giftCards.id, card.id)));
    await tx.insert(giftCardRedemptions).values({ tenantId, giftCardId: card.id, orderId, paymentId: r.payment.id, amountCents: cents });
    await audit(tx, tenantId, actor, { type: 'gift_card', id: card.id }, 'gift_card.redeemed', { code: card.code, order: order.number, cents });
    return { payment: r.payment, order: r.order, usedCents: cents, balanceCents: card.balanceCents - cents, depositCovered: r.order.paidCents >= order.depositDueCents && (order.status === 'draft' || order.status === 'quote_sent') };
  });
}

/**
 * Money refunded from a gift-card payment goes back on the card it came from (QA JG-02), never out as cash.
 * Called inside the refund's transaction. A cancelled card still gets its balance back; it just cannot be spent.
 */
export async function restoreGiftCardTx(tx: Tx, tenantId: string, paymentId: string, cents: number) {
  const [red] = await tx.select().from(giftCardRedemptions).where(and(eq(giftCardRedemptions.tenantId, tenantId), eq(giftCardRedemptions.paymentId, paymentId))).limit(1);
  if (!red || cents <= 0) return null;
  const [card] = await tx.select().from(giftCards).where(and(eq(giftCards.tenantId, tenantId), eq(giftCards.id, red.giftCardId))).for('update').limit(1);
  if (!card) return null;
  const back = Math.min(cents, card.initialCents - card.balanceCents);
  if (back <= 0) return null;
  await tx.update(giftCards).set({ balanceCents: card.balanceCents + back }).where(and(eq(giftCards.tenantId, tenantId), eq(giftCards.id, card.id)));
  await audit(tx, tenantId, { type: 'system' }, { type: 'gift_card', id: card.id }, 'gift_card.restored', { code: card.code, cents: back, payment: paymentId });
  return { code: card.code, cents: back };
}
