/** Shared party roles (migration 0071). Constraints and RLS live in the migration. */
import { pgSchema, primaryKey, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import { createdAt, tenantId } from './columns';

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
