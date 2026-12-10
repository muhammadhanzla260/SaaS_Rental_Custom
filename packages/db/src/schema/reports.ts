import { sql } from 'drizzle-orm';
import { check, date, pgTable, primaryKey, text, uuid } from 'drizzle-orm/pg-core';
import { createdAt, tenantId, tenants } from '@rental/platform-db/schema';

/**
 * Reports someone set to "Email weekly" (one per report per workspace). The
 * worker sends them together on Monday mornings in the workspace's time zone.
 */
export const reportSchedules = pgTable(
  'report_schedules',
  {
    tenantId: tenantId().references(() => tenants.id, { onDelete: 'cascade' }),
    reportKey: text('report_key').notNull(),
    /** The period switch at the time it was scheduled (never 'custom'). */
    period: text('period').notNull().default('this_month'),
    locationId: uuid('location_id'),
    createdByUserId: text('created_by_user_id'),
    lastSentOn: date('last_sent_on', { mode: 'string' }),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({ columns: [t.tenantId, t.reportKey] }),
    check('report_schedules_period', sql`${t.period} in ('this_month','last_month','quarter','year')`),
  ],
);
