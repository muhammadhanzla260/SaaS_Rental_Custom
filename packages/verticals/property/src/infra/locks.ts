/**
 * The workspace money lock (QA JG-03, AC-02). Lock order for every money path: this lock, then the lease
 * row, then ledger balances (post_entries locks each balance it touches).
 *
 *  - Money coming in or moving inside trust (a payment, a bill, a late fee, clearing, a fee taken from an
 *    owner's cleared money) takes it SHARED: those run side by side; two on the same lease wait on the
 *    lease row, two on the same owner wait on that owner's balance row, and the database refuses any
 *    overdraft.
 *  - Money going out of trust (owner payouts, vendor payments, deposit refunds, fee transfers) takes it
 *    EXCLUSIVE, so nothing is half-recorded while it decides what may leave.
 *
 * A transaction must never take the shared lock and then ask for the exclusive one (two such transactions
 * would wait on each other): money-out paths take the exclusive lock first, before any lease.
 */
import { sql } from 'drizzle-orm';
import type { Tx } from '@rental/db';

const KEY = sql`hashtextextended('payouts/' || current_setting('app.tenant_id'), 0)`;

export const lockMoneyIn = (tx: Tx) => tx.execute(sql`select pg_advisory_xact_lock_shared(${KEY})`);
export const lockMoneyOut = (tx: Tx) => tx.execute(sql`select pg_advisory_xact_lock(${KEY})`);

/** The Postgres error code behind a driver or ORM error, if any. */
export function pgCode(e: unknown): string | undefined {
  for (let x: unknown = e, i = 0; x && i < 5; i++) {
    const code = (x as { code?: unknown }).code;
    if (typeof code === 'string' && /^[0-9A-Z]{5}$/.test(code)) return code;
    x = (x as { cause?: unknown }).cause;
  }
  return undefined;
}

/** Lock wait timed out, deadlock, or serialization failure: safe to run the whole transaction again. */
export const isRetryable = (e: unknown) => ['55P03', '40P01', '40001'].includes(pgCode(e) ?? '');
