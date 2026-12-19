import { sql } from 'drizzle-orm';
import type { AnyDb as Db } from '@rental/platform-db';

/**
 * Shared throttle (migration 0058), counted in the database so every server instance sees the same
 * numbers. Returns 0 when allowed, else the seconds to wait.
 */
export async function throttleHit(db: Db, key: string, rule: { limit: number; windowSec: number; blockSec: number }): Promise<number> {
  const [r] = (await db.execute(sql`select app_throttle_hit(${key}, ${rule.limit}::int, ${rule.windowSec}::int, ${rule.blockSec}::int) as wait`)) as unknown as [{ wait: number }];
  return Number(r?.wait ?? 0);
}

export async function throttleClear(db: Db, key: string): Promise<void> {
  await db.execute(sql`select app_throttle_clear(${key})`);
}

export async function throttlePrune(db: Db): Promise<number> {
  const [r] = (await db.execute(sql`select app_throttle_prune() as n`)) as unknown as [{ n: number }];
  return Number(r?.n ?? 0);
}

/** The limits, in one place. */
export const THROTTLE = {
  /**
   * Password attempts on one account: the 5th attempt within 15 minutes is refused (a limit counts the hit
   * that reaches it), so 4 tries, then 15 minutes locked, even with the right password (QA JG-S106-04).
   */
  loginAccount: { limit: 5, windowSec: 900, blockSec: 900 },
  /** Password attempts from one address, any account. */
  loginAddress: { limit: 30, windowSec: 900, blockSec: 900 },
  /** New accounts from one address. */
  signupAddress: { limit: 5, windowSec: 3600, blockSec: 3600 },
  /** Online bookings from one address (the public booking page). */
  onlineBooking: { limit: 10, windowSec: 3600, blockSec: 3600 },
  /** Codes and links mailed to one address (sign-up, verify, sign-in link, reset). */
  mailRecipient: { limit: 5, windowSec: 3600, blockSec: 3600 },
} as const;

/** The login row for an email (better-auth's users table, no RLS), or null. Used by sign-up and sign-in links. */
export async function loginByEmail(db: Db, email: string): Promise<{ id: string; email: string; name: string; emailVerified: boolean } | null> {
  const rows = (await db.execute(sql`select id, email, name, email_verified from users where lower(email) = ${email.trim().toLowerCase()} limit 1`)) as unknown as { id: string; email: string; name: string; email_verified: boolean }[];
  const u = rows[0];
  return u ? { id: u.id, email: u.email, name: u.name, emailVerified: u.email_verified } : null;
}
