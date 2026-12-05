/**
 * Every property transaction runs in the workspace's own time zone, so "today", month boundaries and
 * the database's current_date are the business's, not UTC's: an evening payment on the last day of a
 * month in Texas belongs to that month.
 */
import { sql } from 'drizzle-orm';
import { withTenant, type Db, type Tx } from '@rental/db';

export function run<T>(db: Db, tenantId: string, fn: (tx: Tx) => Promise<T>): Promise<T> {
  return withTenant(db, tenantId, async (tx) => {
    await tx.execute(sql`select set_config('TimeZone', coalesce((select timezone from public.tenants where id = ${tenantId}), 'UTC'), true)`);
    return fn(tx);
  }, { verticals: 'all' });
}

/** Today's date where the business is. */
export async function today(tx: Tx): Promise<string> {
  const rows = await tx.execute<{ d: string }>(sql`select current_date::text as d`);
  return rows[0]!.d;
}
