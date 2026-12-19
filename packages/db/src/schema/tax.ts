import { sql } from 'drizzle-orm';
import { boolean, check, foreignKey, numeric, pgTable, primaryKey, text, uuid } from 'drizzle-orm/pg-core';
import { createdAt, id, locations, tenantId, tenants } from '@rental/platform-db/schema';

/** Sales tax rates per workspace or location (events). */
export const taxRates = pgTable(
  'tax_rates',
  {
    tenantId: tenantId().references(() => tenants.id, { onDelete: 'cascade' }),
    id: id(),
    locationId: uuid('location_id'),
    name: text('name').notNull(),
    rate: numeric('rate', { precision: 7, scale: 4 }).notNull(),
    isDefault: boolean('is_default').notNull().default(false),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({ columns: [t.tenantId, t.id] }),
    foreignKey({ columns: [t.tenantId, t.locationId], foreignColumns: [locations.tenantId, locations.id] }).onDelete('cascade'),
    check('tax_rates_rate', sql`${t.rate} >= 0 and ${t.rate} <= 100`),
  ],
);
