import { bigint, date, foreignKey, pgTable, primaryKey, text, timestamp, unique, uuid } from 'drizzle-orm/pg-core';
import { createdAt, id, tenantId } from './columns';
import { orders } from './commerce';
import { tenants } from './org';

/** Gift cards (payment plan, release 4): a code with a balance; redeeming records a "Gift card" payment. */
export const giftCards = pgTable(
  'gift_cards',
  {
    tenantId: tenantId().references(() => tenants.id, { onDelete: 'cascade' }),
    id: id(),
    code: text('code').notNull(),
    initialCents: bigint('initial_cents', { mode: 'number' }).notNull(),
    balanceCents: bigint('balance_cents', { mode: 'number' }).notNull(),
    recipientName: text('recipient_name'),
    recipientEmail: text('recipient_email'),
    note: text('note'),
    /** How the buyer paid for it (or "free" for a giveaway). */
    paidBy: text('paid_by').notNull().default('cash'),
    validUntil: date('valid_until'),
    voidedAt: timestamp('voided_at', { withTimezone: true }),
    createdByUserId: text('created_by_user_id'),
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.tenantId, t.id] }), unique('gift_cards_code').on(t.tenantId, t.code)],
);

export const giftCardRedemptions = pgTable(
  'gift_card_redemptions',
  {
    tenantId: tenantId().references(() => tenants.id, { onDelete: 'cascade' }),
    id: id(),
    giftCardId: uuid('gift_card_id').notNull(),
    orderId: uuid('order_id').notNull(),
    paymentId: uuid('payment_id').notNull(),
    amountCents: bigint('amount_cents', { mode: 'number' }).notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({ columns: [t.tenantId, t.id] }),
    foreignKey({ columns: [t.tenantId, t.giftCardId], foreignColumns: [giftCards.tenantId, giftCards.id] }).onDelete('cascade'),
    foreignKey({ columns: [t.tenantId, t.orderId], foreignColumns: [orders.tenantId, orders.id] }).onDelete('cascade'),
  ],
);

export type GiftCardRow = typeof giftCards.$inferSelect;
