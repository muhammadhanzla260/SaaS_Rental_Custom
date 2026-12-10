/**
 * Identity hardening (plan section 13): two-step verification status and step-up confirmation.
 * Login tables are global (not tenant data), read through the app role like better-auth does.
 */
import { and, eq, sql } from 'drizzle-orm';
import type { AnyDb as Db } from '@rental/platform-db';
import { accounts, sessions, users } from '@rental/platform-db/schema';

export async function twoFactorEnabledFor(db: Db, by: { userId: string } | { email: string }): Promise<boolean> {
  const where = 'userId' in by ? eq(users.id, by.userId) : sql`${users.email} = ${by.email.trim().toLowerCase()}`;
  const [r] = await db.select({ on: users.twoFactorEnabled }).from(users).where(where).limit(1);
  return r?.on ?? false;
}

/** Record a fresh step-up (the person just re-entered a code or password) on this session. */
export async function markStepUp(db: Db, sessionToken: string): Promise<void> {
  await db.update(sessions).set({ stepUpAt: new Date() }).where(eq(sessions.token, sessionToken));
}

/** Seconds since this session last stepped up, or null if never. */
export async function stepUpAgeSeconds(db: Db, sessionToken: string): Promise<number | null> {
  const [r] = await db.select({ at: sessions.stepUpAt }).from(sessions).where(eq(sessions.token, sessionToken)).limit(1);
  return r?.at ? Math.floor((Date.now() - r.at.getTime()) / 1000) : null;
}

/** The stored password hash for step-up checks (null when the person signs in by email link only). */
export async function credentialPasswordHash(db: Db, userId: string): Promise<string | null> {
  const [r] = await db.select({ hash: accounts.password }).from(accounts).where(and(eq(accounts.userId, userId), eq(accounts.providerId, 'credential'))).limit(1);
  return r?.hash ?? null;
}
