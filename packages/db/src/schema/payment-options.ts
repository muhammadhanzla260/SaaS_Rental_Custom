import { sql } from 'drizzle-orm';
import { bigint, boolean, check, foreignKey, integer, pgTable, primaryKey, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { createdAt, id, tenantId, updatedAt } from './columns';
import { orders } from './commerce';
import { locations, tenants } from './org';

/** The ways an owner lets customers pay (Zelle, cash, pay the driver...), per workspace or per location. */
export const paymentOptions = pgTable(
  'payment_options',
  {
    tenantId: tenantId().references(() => tenants.id, { onDelete: 'cascade' }),
    id: id(),
    locationId: uuid('location_id'),
    kind: text('kind').notNull(),
    label: text('label').notNull(),
    /** What the customer sees; {order} and {amount} are filled in. */
    instructions: text('instructions'),
    enabled: boolean('enabled').notNull().default(true),
    sortOrder: integer('sort_order').notNull().default(0),
    minCents: bigint('min_cents', { mode: 'number' }),
    maxCents: bigint('max_cents', { mode: 'number' }),
    appliesTo: text('applies_to').notNull().default('both'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    primaryKey({ columns: [t.tenantId, t.id] }),
    foreignKey({ columns: [t.tenantId, t.locationId], foreignColumns: [locations.tenantId, locations.id] }).onDelete('cascade'),
    uniqueIndex('payment_options_kind_scope').on(t.tenantId, t.kind, sql`coalesce(${t.locationId}, '00000000-0000-0000-0000-000000000000'::uuid)`),
    check('payment_options_kind', sql`${t.kind} in ('cash','check','zelle','venmo','cash_app','ach','pay_driver','other')`),
    check('payment_options_applies', sql`${t.appliesTo} in ('both','deposit','balance')`),
  ],
);

/** A customer chose a manual way to pay; the office sees it until the money is recorded. */
export const paymentPromises = pgTable(
  'payment_promises',
  {
    tenantId: tenantId().references(() => tenants.id, { onDelete: 'cascade' }),
    id: id(),
    orderId: uuid('order_id').notNull(),
    kind: text('kind').notNull(),
    label: text('label').notNull(),
    plan: text('plan').notNull(),
    amountCents: bigint('amount_cents', { mode: 'number' }).notNull(),
    status: text('status').notNull().default('pending'),
    paymentId: uuid('payment_id'),
    createdAt: createdAt(),
    resolvedAt: timestamp('resolved_at', { withTimezone: true }),
  },
  (t) => [
    primaryKey({ columns: [t.tenantId, t.id] }),
    foreignKey({ columns: [t.tenantId, t.orderId], foreignColumns: [orders.tenantId, orders.id] }).onDelete('cascade'),
    uniqueIndex('payment_promises_one_open').on(t.tenantId, t.orderId).where(sql`${t.status} = 'pending'`),
    check('payment_promises_plan', sql`${t.plan} in ('deposit','full','balance')`),
    check('payment_promises_status', sql`${t.status} in ('pending','received','replaced','cancelled')`),
  ],
);

export type PaymentOptionRow = typeof paymentOptions.$inferSelect;
export type PaymentPromiseRow = typeof paymentPromises.$inferSelect;
