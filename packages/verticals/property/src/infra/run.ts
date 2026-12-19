/**
 * Every property transaction runs in the workspace's own time zone, so "today", month boundaries and
 * the database's current_date are the business's, not UTC's: an evening payment on the last day of a
 * month in Texas belongs to that month.
 *
 * A transaction that lost a lock wait (busy moment, deadlock) is run again from the start, up to three
 * times with a short random pause; after that the person sees a plain message, never a database error
 * (QA AC-02). Everything a transaction does is rolled back before a retry, so running it again is safe.
 */
import { sql } from 'drizzle-orm';
import type { Db, Tx } from '../db';
import { withTenant } from '@rental/platform-db';
import { OrgError } from '@rental/platform';
import { isRetryable } from './locks';

const ATTEMPTS = 3;
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function run<T>(db: Db, tenantId: string, fn: (tx: Tx) => Promise<T>): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await withTenant(db, tenantId, async (tx) => {
        await tx.execute(sql`select set_config('TimeZone', coalesce((select timezone from public.tenants where id = ${tenantId}), 'UTC'), true)`);
        return fn(tx);
      });
    } catch (e) {
      // The database refused to spend money that is not there (it would be another client's): say so plainly.
      const db = (e as { cause?: Error }).cause;
      if (db && /INSUFFICIENT_CLIENT_FUNDS/.test(db.message)) {
        throw Object.assign(new OrgError("There is not enough cleared money in the trust account for this, so nothing was changed. Paying it would use another client's money. Check Money problems under Owner payouts, or wait until payments clear.", 'invalid'), { cause: db });
      }
      if (!isRetryable(e)) throw e;
      if (attempt >= ATTEMPTS) throw new OrgError('Many things are being saved at this moment. Please try again in a few seconds; nothing was changed.', 'conflict');
      await pause(150 * attempt + Math.floor(Math.random() * 250));
    }
  }
}

/** Today's date where the business is. */
export async function today(tx: Tx): Promise<string> {
  const rows = await tx.execute<{ d: string }>(sql`select current_date::text as d`);
  return rows[0]!.d;
}
