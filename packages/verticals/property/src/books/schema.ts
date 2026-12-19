/** Shared party roles (migration 0071). Constraints and RLS live in the migration. */
import { pgSchema, pgTable, primaryKey, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import { createdAt, tenantId } from '@rental/platform-db/schema';

export const platformSchema = pgSchema('platform');

export const partyRoles = platformSchema.table(
  'party_roles',
  {
    tenantId: tenantId(),
    partyId: uuid('party_id').notNull(),
    role: text('role').notNull(),
    since: timestamp('since', { withTimezone: true }).notNull().defaultNow(),
    until: timestamp('until', { withTimezone: true }),
    createdAt: createdAt(),
    createdBy: text('created_by').notNull().default('system'),
  },
  (t) => [primaryKey({ columns: [t.tenantId, t.partyId, t.role] })],
);

/** The property-only columns of public.customers (migration 0002): a phone a team member has verified. */
export const partyPhones = pgTable('customers', {
  tenantId: tenantId(),
  id: uuid('id').notNull(),
  verifiedPhone: text('verified_phone'),
  verifiedPhoneAt: timestamp('verified_phone_at', { withTimezone: true }),
  verifiedPhoneBy: text('verified_phone_by'),
});
