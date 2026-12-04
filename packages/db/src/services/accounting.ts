/**
 * Accounting connections (QuickBooks Online): the encrypted tokens, the owner's account choices, what was sent
 * (links) and the sync log. The sync itself lives in @rental/payments (quickbooks.ts); this file is storage and the
 * reads it needs. Event orders only for now (the default scope), so car bookings never reach QuickBooks.
 */
import { and, asc, desc, eq, gte, inArray, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import { withTenant, type Db } from '../client';
import { decryptSecret, encryptSecret } from '../crypto';
import { accountingConnections, accountingLinks, accountingSyncLog, customers, orderLines, orders, payments, refunds } from '../schema';
import { audit, type Actor } from './audit';
import { OrgError } from './errors';

/** What the owner chooses after connecting. Account ids are QuickBooks ids (strings). */
export const accountingSettingsSchema = z.object({
  /** Income account for rentals and fees (the "Rental" items). */
  incomeAccountId: z.string().max(40).optional(),
  /** Where payments go: Undeposited Funds (default) or a bank account. */
  depositAccountId: z.string().max(40).optional(),
  /** Liability account for gift cards; without it, gift-card payments are not sent. */
  giftCardAccountId: z.string().max(40).optional(),
  /** Account the "Sales tax" line posts to (usually a sales tax liability). Defaults to the income account. */
  taxAccountId: z.string().max(40).optional(),
  /** Orders, payments and refunds from this date on are sent. */
  syncFrom: z.iso.date().optional(),
  /** Off: nothing is sent until the owner switches it on (after choosing accounts). */
  enabled: z.boolean().default(false),
});
export type AccountingSettings = z.infer<typeof accountingSettingsSchema>;

export type AccountingConnectionView = {
  id: string; environment: string; realmId: string; companyName: string | null; status: string; settings: AccountingSettings;
  connectedAt: Date; lastSyncAt: Date | null; lastError: string | null;
};

const view = (c: typeof accountingConnections.$inferSelect): AccountingConnectionView => ({
  id: c.id, environment: c.environment, realmId: c.realmId, companyName: c.companyName, status: c.status,
  settings: accountingSettingsSchema.parse(c.settings ?? {}), connectedAt: c.connectedAt, lastSyncAt: c.lastSyncAt, lastError: c.lastError,
});

export function getAccountingConnection(db: Db, tenantId: string) {
  return withTenant(db, tenantId, async (tx) => {
    const [c] = await tx.select().from(accountingConnections).where(and(eq(accountingConnections.tenantId, tenantId), eq(accountingConnections.provider, 'quickbooks'))).limit(1);
    return c && c.status !== 'disconnected' ? view(c) : null;
  });
}

/** After Intuit's sign-in: store the company and its tokens (a reconnect replaces them and keeps the settings). */
export function saveAccountingConnection(
  db: Db, tenantId: string, actor: Actor,
  p: { environment: 'sandbox' | 'production'; realmId: string; companyName: string | null; accessToken: string; accessExpiresAt: Date; refreshToken: string; refreshExpiresAt: Date | null },
) {
  return withTenant(db, tenantId, async (tx) => {
    const [existing] = await tx.select().from(accountingConnections).where(and(eq(accountingConnections.tenantId, tenantId), eq(accountingConnections.provider, 'quickbooks'))).limit(1);
    // A different company means the old links point at the wrong books: start clean.
    if (existing && existing.realmId !== p.realmId) await tx.delete(accountingLinks).where(and(eq(accountingLinks.tenantId, tenantId), eq(accountingLinks.provider, 'quickbooks')));
    const values = {
      environment: p.environment, realmId: p.realmId, companyName: p.companyName, status: 'active', lastError: null,
      accessTokenEnc: encryptSecret(p.accessToken), accessExpiresAt: p.accessExpiresAt, refreshTokenEnc: encryptSecret(p.refreshToken), refreshExpiresAt: p.refreshExpiresAt,
      settings: existing && existing.realmId === p.realmId ? existing.settings : { syncFrom: new Date().toISOString().slice(0, 10), enabled: false },
      connectedAt: new Date(),
    };
    const [row] = existing
      ? await tx.update(accountingConnections).set(values).where(eq(accountingConnections.id, existing.id)).returning()
      : await tx.insert(accountingConnections).values({ tenantId, provider: 'quickbooks', ...values }).returning();
    await audit(tx, tenantId, actor, { type: 'accounting', id: row!.id }, 'accounting.connected', { provider: 'quickbooks', company: p.companyName, environment: p.environment });
    return view(row!);
  });
}

export function saveAccountingSettings(db: Db, tenantId: string, actor: Actor, raw: unknown) {
  const s = accountingSettingsSchema.parse(raw);
  return withTenant(db, tenantId, async (tx) => {
    const [row] = await tx.update(accountingConnections).set({ settings: s })
      .where(and(eq(accountingConnections.tenantId, tenantId), eq(accountingConnections.provider, 'quickbooks'))).returning();
    if (!row) throw new OrgError('QuickBooks is not connected.', 'invalid');
    await audit(tx, tenantId, actor, { type: 'accounting', id: row.id }, 'accounting.settings_saved', { enabled: s.enabled, syncFrom: s.syncFrom });
    return view(row);
  });
}

export function disconnectAccounting(db: Db, tenantId: string, actor: Actor) {
  return withTenant(db, tenantId, async (tx) => {
    const [row] = await tx.update(accountingConnections).set({ status: 'disconnected', accessTokenEnc: encryptSecret('-'), refreshTokenEnc: encryptSecret('-') })
      .where(and(eq(accountingConnections.tenantId, tenantId), eq(accountingConnections.provider, 'quickbooks'))).returning();
    if (row) await audit(tx, tenantId, actor, { type: 'accounting', id: row.id }, 'accounting.disconnected', { provider: 'quickbooks' });
    return row ? { refreshToken: null as string | null } : null;
  });
}

/** The tokens, decrypted for server use only. */
export function accountingTokens(db: Db, tenantId: string) {
  return withTenant(db, tenantId, async (tx) => {
    const [c] = await tx.select().from(accountingConnections).where(and(eq(accountingConnections.tenantId, tenantId), eq(accountingConnections.provider, 'quickbooks'))).limit(1);
    if (!c || c.status === 'disconnected') return null;
    return { id: c.id, environment: c.environment as 'sandbox' | 'production', realmId: c.realmId, accessToken: decryptSecret(c.accessTokenEnc), accessExpiresAt: c.accessExpiresAt, refreshToken: decryptSecret(c.refreshTokenEnc), settings: accountingSettingsSchema.parse(c.settings ?? {}), lastSyncAt: c.lastSyncAt };
  });
}

/**
 * Refresh the access token under a row lock, so two syncs never use the same refresh token (Intuit rotates it).
 * `refresh` gets the current refresh token and returns the new pair; it runs only if the token is (nearly) expired.
 */
export function refreshAccountingTokens(
  db: Db, tenantId: string,
  refresh: (refreshToken: string) => Promise<{ accessToken: string; accessExpiresAt: Date; refreshToken: string; refreshExpiresAt: Date | null }>,
) {
  return withTenant(db, tenantId, async (tx) => {
    const [c] = await tx.select().from(accountingConnections).where(and(eq(accountingConnections.tenantId, tenantId), eq(accountingConnections.provider, 'quickbooks'))).for('update').limit(1);
    if (!c || c.status === 'disconnected') throw new OrgError('QuickBooks is not connected.', 'invalid');
    if (c.accessExpiresAt.getTime() - Date.now() > 5 * 60_000) return decryptSecret(c.accessTokenEnc);
    try {
      const t = await refresh(decryptSecret(c.refreshTokenEnc));
      await tx.update(accountingConnections).set({
        accessTokenEnc: encryptSecret(t.accessToken), accessExpiresAt: t.accessExpiresAt, refreshTokenEnc: encryptSecret(t.refreshToken), refreshExpiresAt: t.refreshExpiresAt, status: 'active',
      }).where(eq(accountingConnections.id, c.id));
      return t.accessToken;
    } catch (e) {
      await tx.update(accountingConnections).set({ status: 'needs_attention', lastError: 'QuickBooks needs you to connect again (the sign-in expired or was removed).' }).where(eq(accountingConnections.id, c.id));
      throw e;
    }
  });
}

export function markAccountingSynced(db: Db, tenantId: string, error: string | null) {
  return withTenant(db, tenantId, (tx) => tx.update(accountingConnections).set({ lastSyncAt: new Date(), lastError: error })
    .where(and(eq(accountingConnections.tenantId, tenantId), eq(accountingConnections.provider, 'quickbooks'))));
}

// ---- links and log -----------------------------------------------------------------------------------------------

export type AccountingEntity = 'customer' | 'item' | 'invoice' | 'payment' | 'refund' | 'account';

export function getLinks(db: Db, tenantId: string, entity: AccountingEntity, localIds: string[]) {
  if (!localIds.length) return Promise.resolve(new Map<string, typeof accountingLinks.$inferSelect>());
  return withTenant(db, tenantId, async (tx) => new Map((await tx.select().from(accountingLinks)
    .where(and(eq(accountingLinks.tenantId, tenantId), eq(accountingLinks.provider, 'quickbooks'), eq(accountingLinks.entity, entity), inArray(accountingLinks.localId, localIds)))).map((l) => [l.localId, l])));
}

export function saveLink(db: Db, tenantId: string, p: { entity: AccountingEntity; localId: string; remoteId: string; syncToken?: string | null; fingerprint?: string | null }) {
  return withTenant(db, tenantId, (tx) => tx.insert(accountingLinks).values({ tenantId, provider: 'quickbooks', entity: p.entity, localId: p.localId, remoteId: p.remoteId, syncToken: p.syncToken ?? null, fingerprint: p.fingerprint ?? null })
    .onConflictDoUpdate({
      target: [accountingLinks.tenantId, accountingLinks.provider, accountingLinks.entity, accountingLinks.localId],
      set: { remoteId: p.remoteId, syncToken: p.syncToken ?? null, fingerprint: p.fingerprint ?? null, syncedAt: new Date() },
    }));
}

export function logSync(db: Db, tenantId: string, p: { entity: string; localId?: string | null; label?: string | null; action: string; ok: boolean; message?: string | null }) {
  return withTenant(db, tenantId, (tx) => tx.insert(accountingSyncLog).values({
    tenantId, provider: 'quickbooks', entity: p.entity, localId: p.localId ?? null, label: p.label ?? null, action: p.action, ok: p.ok, message: p.message ? p.message.slice(0, 2000) : null,
  }));
}

export function recentSyncLog(db: Db, tenantId: string, limit = 50) {
  return withTenant(db, tenantId, (tx) => tx.select().from(accountingSyncLog).where(eq(accountingSyncLog.tenantId, tenantId)).orderBy(desc(accountingSyncLog.createdAt)).limit(limit));
}

// ---- what to send ---------------------------------------------------------------------------------------------------

/** Booked, completed or cancelled event orders changed since `since` (and on/after the sync start date). */
export function ordersToSync(db: Db, tenantId: string, p: { from: string; since: Date | null; limit: number }) {
  return withTenant(db, tenantId, async (tx) => {
    const changed = p.since ? new Date(p.since.getTime() - 60 * 60_000) : null;
    const rows = await tx.select().from(orders).where(and(
      eq(orders.tenantId, tenantId), inArray(orders.status, ['booked', 'completed', 'cancelled']),
      sql`${orders.createdAt} >= ${p.from}::date`, changed ? gte(orders.updatedAt, changed) : undefined,
    )).orderBy(asc(orders.updatedAt)).limit(p.limit);
    if (!rows.length) return [];
    const lines = await tx.select().from(orderLines).where(and(eq(orderLines.tenantId, tenantId), inArray(orderLines.orderId, rows.map((o) => o.id))));
    const custs = await tx.select().from(customers).where(and(eq(customers.tenantId, tenantId), inArray(customers.id, [...new Set(rows.map((o) => o.customerId))])));
    const byCust = new Map(custs.map((c) => [c.id, c]));
    return rows.map((o) => ({ order: o, lines: lines.filter((l) => l.orderId === o.id), customer: byCust.get(o.customerId)! }));
  });
}

/** Payments received on/after the start date that QuickBooks does not have yet (event orders only). */
export function paymentsToSync(db: Db, tenantId: string, p: { from: string; limit: number }) {
  return withTenant(db, tenantId, (tx) => tx.select({ payment: payments, orderStatus: orders.status, customerId: orders.customerId }).from(payments)
    .innerJoin(orders, and(eq(orders.tenantId, payments.tenantId), eq(orders.id, payments.orderId)))
    .leftJoin(accountingLinks, and(eq(accountingLinks.tenantId, payments.tenantId), eq(accountingLinks.provider, 'quickbooks'), eq(accountingLinks.entity, 'payment'), sql`${accountingLinks.localId} = ${payments.id}::text`))
    .where(and(eq(payments.tenantId, tenantId), eq(payments.status, 'received'), sql`${payments.amountCents} > 0`, sql`${payments.receivedAt} >= ${p.from}::date`, isNull(accountingLinks.id)))
    .orderBy(asc(payments.receivedAt)).limit(p.limit));
}

/** Refunds given back on/after the start date that QuickBooks does not have yet. */
export function refundsToSync(db: Db, tenantId: string, p: { from: string; limit: number }) {
  return withTenant(db, tenantId, (tx) => tx.select({ refund: refunds, customerId: orders.customerId }).from(refunds)
    .innerJoin(orders, and(eq(orders.tenantId, refunds.tenantId), eq(orders.id, refunds.orderId)))
    .leftJoin(accountingLinks, and(eq(accountingLinks.tenantId, refunds.tenantId), eq(accountingLinks.provider, 'quickbooks'), eq(accountingLinks.entity, 'refund'), sql`${accountingLinks.localId} = ${refunds.id}::text`))
    .where(and(eq(refunds.tenantId, tenantId), eq(refunds.status, 'done'), sql`${refunds.createdAt} >= ${p.from}::date`, isNull(accountingLinks.id)))
    .orderBy(asc(refunds.createdAt)).limit(p.limit));
}

export type SyncOrder = Awaited<ReturnType<typeof ordersToSync>>[number];

