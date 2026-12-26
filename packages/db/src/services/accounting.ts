/**
 * Accounting connections (QuickBooks Online): the encrypted tokens, the settings Rent Hatch fills in on connect (account
 * and item ids, with the owner's overrides), what was sent (links), what still has to be sent (the outbox, filled by
 * triggers, 0070) and the sync log. The sync itself lives in @rental/payments (quickbooks-sync.ts); this file is storage
 * and the reads it needs. Event orders only, so car bookings never reach QuickBooks.
 */
import { and, asc, desc, eq, inArray, lte, sql } from 'drizzle-orm';
import { parsePreferences, utcToWallTime } from '@rental/core';
import { z } from 'zod';
import { withTenant, type Db, type Tx } from '../client';
import { decryptSecret, encryptSecret } from '@rental/platform-db';
import {
  accountingConnections, accountingLinks, accountingOutbox, accountingSyncLog, creditApplications, credits, customerAddresses, customers, giftCardRedemptions,
  giftCards, locations, orderLines, orders, payments, productCategories, products, refunds, tenants,
} from '../schema';
import { logActivity } from './activity';
import { type Actor, audit, OrgError } from '@rental/platform';

const accountId = z.string().max(40).optional();

/** Where each kind of money goes in QuickBooks. Filled in by Rent Hatch on connect; the owner may override any of them. */
export const accountingAccountsSchema = z.object({
  /** Rental Income (Rent Hatch): products and custom lines. */
  incomeAccountId: accountId,
  /** Fee Income (Rent Hatch): travel, event location, setup surface, overtime and misc fees. */
  feeAccountId: accountId,
  /** Damage Waiver Income (Rent Hatch). */
  waiverAccountId: accountId,
  /** Discounts Given (Rent Hatch): discounts, coupons and credits used on an order. */
  discountAccountId: accountId,
  /** Where payments go: Undeposited Funds by default. */
  depositAccountId: accountId,
  /** Where refunds are paid from; empty = the same account payments go to. */
  refundAccountId: accountId,
  /** Sales Tax Collected (Rent Hatch), a liability. */
  taxAccountId: accountId,
  /** Gift Card Liability (Rent Hatch). */
  giftCardAccountId: accountId,
  /** Tips Payable (Rent Hatch): tips owed to the crew. */
  tipsAccountId: accountId,
  /** Card Fee Income (Rent Hatch): the card fee the customer paid. */
  cardFeeAccountId: accountId,
});
export type AccountingAccounts = z.infer<typeof accountingAccountsSchema>;
export type AccountKey = keyof AccountingAccounts;

/** What Rent Hatch set up in QuickBooks, shown on Settings › Accounting. */
export const accountingSetupSchema = z.object({
  version: z.number().int(),
  at: z.string(),
  /** Item ids by purpose (travel, waiver, tax...). */
  items: z.record(z.string(), z.string()).default({}),
  /** Every account and item it found or created. */
  made: z.array(z.object({ kind: z.enum(['account', 'item', 'company']), key: z.string(), name: z.string(), id: z.string().optional(), created: z.boolean() })).default([]),
}).partial({ items: true, made: true });
export type AccountingSetup = z.infer<typeof accountingSetupSchema>;

export const accountingSettingsSchema = accountingAccountsSchema.extend({
  /** Orders, payments and refunds from this date on are sent. */
  syncFrom: z.iso.date().optional(),
  /** On from the moment QuickBooks is connected; the owner can pause sending. */
  enabled: z.boolean().default(false),
  /** Accounts the owner chose by hand (kept when Rent Hatch checks the setup again). */
  overridden: z.array(z.string()).default([]),
  setup: accountingSetupSchema.optional(),
});
export type AccountingSettings = z.infer<typeof accountingSettingsSchema>;

/** What the owner may change (Advanced): accounts, the start date and the sending switch. */
export const accountingSettingsInputSchema = accountingAccountsSchema.extend({ syncFrom: z.iso.date().optional(), enabled: z.boolean() });

export type AccountingConnectionView = {
  id: string; environment: string; realmId: string; companyName: string | null; status: string; settings: AccountingSettings;
  connectedAt: Date; lastSyncAt: Date | null; lastError: string | null;
};

const parseSettings = (raw: unknown) => {
  const r = accountingSettingsSchema.safeParse(raw ?? {});
  return r.success ? r.data : accountingSettingsSchema.parse({});
};

const view = (c: typeof accountingConnections.$inferSelect): AccountingConnectionView => ({
  id: c.id, environment: c.environment, realmId: c.realmId, companyName: c.companyName, status: c.status,
  settings: parseSettings(c.settings), connectedAt: c.connectedAt, lastSyncAt: c.lastSyncAt, lastError: c.lastError,
});

const qbWhere = (tenantId: string) => and(eq(accountingConnections.tenantId, tenantId), eq(accountingConnections.provider, 'quickbooks'));

export function getAccountingConnection(db: Db, tenantId: string) {
  return withTenant(db, tenantId, async (tx) => {
    const [c] = await tx.select().from(accountingConnections).where(qbWhere(tenantId)).limit(1);
    return c && c.status !== 'disconnected' ? view(c) : null;
  });
}

/**
 * After Intuit's sign-in: store the company and its tokens. Sending is on straight away, from today (a reconnect to the
 * same company keeps the settings and the start date; a different company starts clean).
 */
export function saveAccountingConnection(
  db: Db, tenantId: string, actor: Actor,
  p: { environment: 'sandbox' | 'production'; realmId: string; companyName: string | null; accessToken: string; accessExpiresAt: Date; refreshToken: string; refreshExpiresAt: Date | null; today?: string },
) {
  return withTenant(db, tenantId, async (tx) => {
    const [existing] = await tx.select().from(accountingConnections).where(qbWhere(tenantId)).limit(1);
    const sameCompany = !!existing && existing.realmId === p.realmId;
    // A different company means the old links point at the wrong books: start clean.
    if (existing && !sameCompany) {
      await tx.delete(accountingLinks).where(and(eq(accountingLinks.tenantId, tenantId), eq(accountingLinks.provider, 'quickbooks')));
      await tx.delete(accountingOutbox).where(and(eq(accountingOutbox.tenantId, tenantId), eq(accountingOutbox.provider, 'quickbooks')));
    }
    const today = p.today ?? new Date().toISOString().slice(0, 10);
    const kept = sameCompany ? parseSettings(existing.settings) : null;
    const settings: AccountingSettings = kept ? { ...kept, enabled: true, syncFrom: kept.syncFrom ?? today } : accountingSettingsSchema.parse({ syncFrom: today, enabled: true });
    const values = {
      environment: p.environment, realmId: p.realmId, companyName: p.companyName, status: 'active', lastError: null,
      accessTokenEnc: encryptSecret(p.accessToken), accessExpiresAt: p.accessExpiresAt, refreshTokenEnc: encryptSecret(p.refreshToken), refreshExpiresAt: p.refreshExpiresAt,
      settings, connectedAt: new Date(), syncLockUntil: null,
    };
    const [row] = existing
      ? await tx.update(accountingConnections).set(values).where(eq(accountingConnections.id, existing.id)).returning()
      : await tx.insert(accountingConnections).values({ tenantId, provider: 'quickbooks', ...values }).returning();
    await audit(tx, tenantId, actor, { type: 'accounting', id: row!.id }, 'accounting.connected', { provider: 'quickbooks', company: p.companyName, environment: p.environment });
    return view(row!);
  });
}

/** The owner's changes (Advanced). An account they pick by hand is remembered as theirs and never replaced by the setup. */
export function saveAccountingSettings(db: Db, tenantId: string, actor: Actor, raw: unknown) {
  const input = accountingSettingsInputSchema.parse(raw);
  return withTenant(db, tenantId, async (tx) => {
    const [cur] = await tx.select().from(accountingConnections).where(qbWhere(tenantId)).limit(1);
    if (!cur || cur.status === 'disconnected') throw new OrgError('QuickBooks is not connected.', 'invalid');
    const prev = parseSettings(cur.settings);
    const keys = Object.keys(accountingAccountsSchema.shape) as AccountKey[];
    const overridden = new Set(prev.overridden);
    for (const k of keys) if ((input[k] ?? undefined) !== (prev[k] ?? undefined)) { if (input[k]) overridden.add(k); else overridden.delete(k); }
    const next: AccountingSettings = { ...prev, ...input, overridden: [...overridden] };
    const [row] = await tx.update(accountingConnections).set({ settings: next }).where(eq(accountingConnections.id, cur.id)).returning();
    await audit(tx, tenantId, actor, { type: 'accounting', id: cur.id }, 'accounting.settings_saved', { enabled: next.enabled, syncFrom: next.syncFrom, overridden: next.overridden });
    return view(row!);
  });
}

/** The sync writes the ids it found or created (never over the owner's own choices). */
export function saveAccountingSetup(db: Db, tenantId: string, accounts: AccountingAccounts, setup: AccountingSetup) {
  return withTenant(db, tenantId, async (tx) => {
    const [cur] = await tx.select().from(accountingConnections).where(qbWhere(tenantId)).limit(1);
    if (!cur) return null;
    const prev = parseSettings(cur.settings);
    const next: AccountingSettings = { ...prev, setup };
    for (const [k, v] of Object.entries(accounts) as [AccountKey, string | undefined][]) if (v && !(prev.overridden.includes(k) && prev[k])) next[k] = v;
    await tx.update(accountingConnections).set({ settings: next }).where(eq(accountingConnections.id, cur.id));
    return next;
  });
}

export function disconnectAccounting(db: Db, tenantId: string, actor: Actor) {
  return withTenant(db, tenantId, async (tx) => {
    const [row] = await tx.update(accountingConnections).set({ status: 'disconnected', accessTokenEnc: encryptSecret('-'), refreshTokenEnc: encryptSecret('-'), syncLockUntil: null })
      .where(qbWhere(tenantId)).returning();
    if (row) {
      await tx.delete(accountingOutbox).where(and(eq(accountingOutbox.tenantId, tenantId), eq(accountingOutbox.provider, 'quickbooks')));
      await audit(tx, tenantId, actor, { type: 'accounting', id: row.id }, 'accounting.disconnected', { provider: 'quickbooks' });
    }
    return row ? { refreshToken: null as string | null } : null;
  });
}

/** The tokens, decrypted for server use only. */
export function accountingTokens(db: Db, tenantId: string) {
  return withTenant(db, tenantId, async (tx) => {
    const [c] = await tx.select().from(accountingConnections).where(qbWhere(tenantId)).limit(1);
    if (!c || c.status === 'disconnected') return null;
    return {
      id: c.id, environment: c.environment as 'sandbox' | 'production', realmId: c.realmId, accessToken: decryptSecret(c.accessTokenEnc), accessExpiresAt: c.accessExpiresAt,
      refreshToken: decryptSecret(c.refreshTokenEnc), settings: parseSettings(c.settings), lastSyncAt: c.lastSyncAt, connectedAt: c.connectedAt,
    };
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
    const [c] = await tx.select().from(accountingConnections).where(qbWhere(tenantId)).for('update').limit(1);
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
  return withTenant(db, tenantId, (tx) => tx.update(accountingConnections).set({ lastSyncAt: new Date(), lastError: error }).where(qbWhere(tenantId)));
}

// ---- one sync at a time ------------------------------------------------------------------------------------------

/**
 * Take the workspace's sync lease (a time-limited lock in the row, safe behind a connection pooler, unlike session
 * advisory locks). Returns false when another sync holds it. A crashed sync frees it when the lease runs out.
 */
export function acquireSyncLease(db: Db, tenantId: string, seconds = 300) {
  return withTenant(db, tenantId, async (tx) => {
    const rows = await tx.update(accountingConnections).set({ syncLockUntil: sql`now() + make_interval(secs => ${seconds})` })
      .where(and(qbWhere(tenantId), sql`(${accountingConnections.syncLockUntil} IS NULL OR ${accountingConnections.syncLockUntil} < now())`)).returning({ id: accountingConnections.id });
    return rows.length > 0;
  });
}

export function releaseSyncLease(db: Db, tenantId: string) {
  return withTenant(db, tenantId, (tx) => tx.update(accountingConnections).set({ syncLockUntil: null }).where(qbWhere(tenantId)));
}

// ---- the outbox ---------------------------------------------------------------------------------------------------

export type OutboxEntity = 'customer' | 'product' | 'order' | 'payment' | 'refund' | 'gift_card';
export type OutboxRow = typeof accountingOutbox.$inferSelect;

/** Dependencies first: a customer and its products exist before the invoice, the invoice before its payments. */
const ORDER: Record<OutboxEntity, number> = { customer: 1, product: 2, order: 3, gift_card: 4, payment: 5, refund: 6 };

/** What is due now, in sending order. */
export function claimOutbox(db: Db, tenantId: string, limit = 100) {
  return withTenant(db, tenantId, async (tx) => {
    const rows = await tx.select().from(accountingOutbox)
      .where(and(eq(accountingOutbox.tenantId, tenantId), eq(accountingOutbox.provider, 'quickbooks'), lte(accountingOutbox.nextAttemptAt, sql`now()`)))
      .orderBy(asc(accountingOutbox.queuedAt)).limit(limit);
    return rows.sort((a, b) => ORDER[a.entity] - ORDER[b.entity] || a.queuedAt.getTime() - b.queuedAt.getTime());
  });
}

/** Sent: remove it, unless it changed again while it was being sent (then it stays queued with the newer change). */
export function outboxDone(db: Db, tenantId: string, row: Pick<OutboxRow, 'id' | 'queuedAt'>) {
  // queued_at has microseconds, a JS Date only milliseconds: compare at millisecond precision.
  return withTenant(db, tenantId, (tx) => tx.delete(accountingOutbox).where(and(
    eq(accountingOutbox.tenantId, tenantId), eq(accountingOutbox.id, row.id),
    sql`date_trunc('milliseconds', ${accountingOutbox.queuedAt}) = ${row.queuedAt.toISOString()}::timestamptz`,
  )));
}

/** Failed: try again later, waiting longer each time (1, 2, 4... minutes, at most 6 hours). */
export function outboxFailed(db: Db, tenantId: string, row: Pick<OutboxRow, 'id' | 'attempts'>, error: string) {
  const minutes = Math.min(2 ** Math.min(row.attempts, 9), 360);
  return withTenant(db, tenantId, (tx) => tx.update(accountingOutbox).set({
    attempts: row.attempts + 1, lastError: error.slice(0, 2000), nextAttemptAt: sql`now() + make_interval(mins => ${minutes})`,
  }).where(and(eq(accountingOutbox.tenantId, tenantId), eq(accountingOutbox.id, row.id))));
}

/** Queue records by hand (the sync's own dependencies, "Retry", tests). */
export function queueAccounting(db: Db, tenantId: string, items: { entity: OutboxEntity; localId: string }[]) {
  if (!items.length) return Promise.resolve();
  return withTenant(db, tenantId, async (tx) => {
    await tx.insert(accountingOutbox).values(items.map((i) => ({ tenantId, entity: i.entity, localId: i.localId })))
      .onConflictDoUpdate({
        target: [accountingOutbox.tenantId, accountingOutbox.provider, accountingOutbox.entity, accountingOutbox.localId],
        set: { queuedAt: sql`now()`, nextAttemptAt: sql`now()`, attempts: 0, lastError: null },
      });
  });
}

/** A customer's details changed: their open invoices carry the email and address too, so queue those orders. */
export function queueCustomerInvoices(db: Db, tenantId: string, customerId: string) {
  return withTenant(db, tenantId, async (tx) => {
    const rows = await tx.select({ id: orders.id }).from(orders)
      .innerJoin(accountingLinks, and(eq(accountingLinks.tenantId, orders.tenantId), eq(accountingLinks.provider, 'quickbooks'), eq(accountingLinks.entity, 'invoice'), sql`${accountingLinks.localId} = ${orders.id}::text`))
      .where(and(eq(orders.tenantId, tenantId), inArray(orders.status, ['booked', 'completed']), sql`(${orders.customerId} = ${customerId}::uuid OR ${orders.billToCustomerId} = ${customerId}::uuid)`));
    if (rows.length) {
      await tx.insert(accountingOutbox).values(rows.map((r) => ({ tenantId, entity: 'order' as const, localId: r.id })))
        .onConflictDoUpdate({ target: [accountingOutbox.tenantId, accountingOutbox.provider, accountingOutbox.entity, accountingOutbox.localId], set: { nextAttemptAt: sql`now()` } });
    }
    return rows.length;
  });
}

/** On connect: every active product becomes its own QuickBooks item, ready for sales-by-product reports. */
export function queueActiveProducts(db: Db, tenantId: string) {
  return withTenant(db, tenantId, async (tx) => {
    const rows = await tx.select({ id: products.id }).from(products).where(and(eq(products.tenantId, tenantId), eq(products.status, 'active')));
    if (rows.length) {
      await tx.insert(accountingOutbox).values(rows.map((r) => ({ tenantId, entity: 'product' as const, localId: r.id })))
        .onConflictDoNothing();
    }
    return rows.length;
  });
}

/** "Retry now": everything waiting after a failure is due again. */
export function retryAccountingNow(db: Db, tenantId: string) {
  return withTenant(db, tenantId, (tx) => tx.update(accountingOutbox).set({ nextAttemptAt: sql`now()` })
    .where(and(eq(accountingOutbox.tenantId, tenantId), eq(accountingOutbox.provider, 'quickbooks'))));
}

/**
 * "Send past records from date X": queue every event order (booked, completed or cancelled) from that date, with its
 * customers, products, payments and refunds, and gift cards sold since. Returns how many were queued.
 */
export function queueAccountingBackfill(db: Db, tenantId: string, from: string) {
  return withTenant(db, tenantId, async (tx) => {
    const ords = await tx.select({ id: orders.id, customerId: orders.customerId, billTo: orders.billToCustomerId }).from(orders)
      .where(and(eq(orders.tenantId, tenantId), eq(orders.vertical, 'events'), inArray(orders.status, ['booked', 'completed', 'cancelled']), sql`coalesce(${orders.bookedAt}, ${orders.createdAt}) >= ${from}::date`));
    const ids = ords.map((o) => o.id);
    const items: { entity: OutboxEntity; localId: string }[] = [];
    for (const c of new Set(ords.flatMap((o) => [o.customerId, o.billTo].filter((x): x is string => !!x)))) items.push({ entity: 'customer', localId: c });
    if (ids.length) {
      const prods = await tx.selectDistinct({ id: orderLines.productId }).from(orderLines).where(and(eq(orderLines.tenantId, tenantId), inArray(orderLines.orderId, ids), sql`${orderLines.productId} IS NOT NULL`));
      for (const p of prods) items.push({ entity: 'product', localId: p.id! });
      for (const id of ids) items.push({ entity: 'order', localId: id });
      for (const p of await tx.select({ id: payments.id }).from(payments).where(and(eq(payments.tenantId, tenantId), inArray(payments.orderId, ids)))) items.push({ entity: 'payment', localId: p.id });
      for (const r of await tx.select({ id: refunds.id }).from(refunds).where(and(eq(refunds.tenantId, tenantId), inArray(refunds.orderId, ids)))) items.push({ entity: 'refund', localId: r.id });
    }
    for (const g of await tx.select({ id: giftCards.id }).from(giftCards).where(and(eq(giftCards.tenantId, tenantId), sql`${giftCards.createdAt} >= ${from}::date`))) items.push({ entity: 'gift_card', localId: g.id });
    for (let i = 0; i < items.length; i += 500) {
      await tx.insert(accountingOutbox).values(items.slice(i, i + 500).map((x) => ({ tenantId, entity: x.entity, localId: x.localId })))
        .onConflictDoUpdate({ target: [accountingOutbox.tenantId, accountingOutbox.provider, accountingOutbox.entity, accountingOutbox.localId], set: { nextAttemptAt: sql`now()`, attempts: 0, lastError: null } });
    }
    // Sending covers everything from the earlier of the two dates.
    const [c] = await tx.select().from(accountingConnections).where(qbWhere(tenantId)).limit(1);
    if (c) {
      const s = parseSettings(c.settings);
      if (!s.syncFrom || from < s.syncFrom) await tx.update(accountingConnections).set({ settings: { ...s, syncFrom: from } }).where(eq(accountingConnections.id, c.id));
    }
    return items.length;
  });
}

// ---- links and log -----------------------------------------------------------------------------------------------

export type AccountingEntity =
  | 'customer' | 'item' | 'invoice' | 'payment' | 'refund' | 'account' | 'product' | 'category' | 'credit_memo' | 'sales_receipt' | 'apply_payment' | 'setup' | 'estimate';
export type AccountingLink = typeof accountingLinks.$inferSelect;

export function getLinks(db: Db, tenantId: string, entity: AccountingEntity, localIds: string[]) {
  if (!localIds.length) return Promise.resolve(new Map<string, AccountingLink>());
  return withTenant(db, tenantId, async (tx) => new Map((await tx.select().from(accountingLinks)
    .where(and(eq(accountingLinks.tenantId, tenantId), eq(accountingLinks.provider, 'quickbooks'), eq(accountingLinks.entity, entity), inArray(accountingLinks.localId, localIds)))).map((l) => [l.localId, l])));
}

export async function getLink(db: Db, tenantId: string, entity: AccountingEntity, localId: string) {
  return (await getLinks(db, tenantId, entity, [localId])).get(localId) ?? null;
}

export function saveLink(db: Db, tenantId: string, p: { entity: AccountingEntity; localId: string; remoteId: string; syncToken?: string | null; fingerprint?: string | null }) {
  return withTenant(db, tenantId, (tx) => tx.insert(accountingLinks).values({ tenantId, provider: 'quickbooks', entity: p.entity, localId: p.localId, remoteId: p.remoteId, syncToken: p.syncToken ?? null, fingerprint: p.fingerprint ?? null })
    .onConflictDoUpdate({
      target: [accountingLinks.tenantId, accountingLinks.provider, accountingLinks.entity, accountingLinks.localId],
      set: { remoteId: p.remoteId, syncToken: p.syncToken ?? null, fingerprint: p.fingerprint ?? null, syncedAt: new Date() },
    }));
}

export function deleteLink(db: Db, tenantId: string, entity: AccountingEntity, localId: string) {
  return withTenant(db, tenantId, (tx) => tx.delete(accountingLinks).where(and(eq(accountingLinks.tenantId, tenantId), eq(accountingLinks.provider, 'quickbooks'), eq(accountingLinks.entity, entity), eq(accountingLinks.localId, localId))));
}

const ENTITY_WORD: Record<string, string> = {
  customer: 'Customer', invoice: 'Invoice', payment: 'Payment', refund: 'Refund', product: 'Product', item: 'Item', account: 'Account', setup: 'Setup',
  credit_memo: 'Credit memo', sales_receipt: 'Gift card sale', gift_card: 'Gift card', connection: 'Connection',
};

/**
 * One line in the QuickBooks sync log. The same line goes to the platform owner's activity log (kind "system"), so the
 * console shows what was sent and what failed (with QuickBooks' own reason), per workspace.
 */
export async function logSync(db: Db, tenantId: string, p: { entity: string; localId?: string | null; label?: string | null; action: string; ok: boolean; message?: string | null; userId?: string | null }) {
  const message = p.message ? p.message.slice(0, 2000) : null;
  await withTenant(db, tenantId, (tx) => tx.insert(accountingSyncLog).values({
    tenantId, provider: 'quickbooks', entity: p.entity, localId: p.localId ?? null, label: p.label ?? null, action: p.action, ok: p.ok, message,
  }));
  await logActivity(db, [{
    tenantId, userId: p.userId ?? null, kind: 'system', name: `QuickBooks: ${ENTITY_WORD[p.entity] ?? p.entity} ${p.action}`.slice(0, 200),
    outcome: p.ok ? (p.action === 'skip' || p.action === 'review' ? 'info' : 'ok') : 'fail',
    message: [p.label, message].filter(Boolean).join(' · ').slice(0, 2000) || null,
    meta: { provider: 'quickbooks', entity: p.entity, localId: p.localId ?? null, action: p.action },
  }]);
}

export function recentSyncLog(db: Db, tenantId: string, limit = 50) {
  return withTenant(db, tenantId, (tx) => tx.select().from(accountingSyncLog).where(eq(accountingSyncLog.tenantId, tenantId)).orderBy(desc(accountingSyncLog.createdAt)).limit(limit));
}

// ---- health and badges -------------------------------------------------------------------------------------------

export type AccountingHealth = {
  synced: Record<string, number>;
  waiting: number;
  attention: { entity: OutboxEntity; localId: string; label: string; error: string | null; attempts: number; nextAttemptAt: Date }[];
};

/** Settings › Accounting: what is in step, what is waiting, and what needs the owner (with the reason). */
export function accountingHealth(db: Db, tenantId: string): Promise<AccountingHealth> {
  return withTenant(db, tenantId, async (tx) => {
    const counts = await tx.select({ entity: accountingLinks.entity, n: sql<number>`count(*)::int` }).from(accountingLinks)
      .where(and(eq(accountingLinks.tenantId, tenantId), eq(accountingLinks.provider, 'quickbooks'), sql`${accountingLinks.remoteId} <> 'skipped'`)).groupBy(accountingLinks.entity);
    const queue = await tx.select().from(accountingOutbox).where(and(eq(accountingOutbox.tenantId, tenantId), eq(accountingOutbox.provider, 'quickbooks'))).orderBy(desc(accountingOutbox.queuedAt)).limit(500);
    const bad = queue.filter((q) => q.attempts > 0);
    const labels = await outboxLabels(tx, tenantId, bad);
    return {
      synced: Object.fromEntries(counts.map((c) => [c.entity, c.n])),
      waiting: queue.filter((q) => q.attempts === 0).length,
      attention: bad.slice(0, 50).map((q) => ({ entity: q.entity, localId: q.localId, label: labels.get(`${q.entity}:${q.localId}`) ?? q.entity, error: q.lastError, attempts: q.attempts, nextAttemptAt: q.nextAttemptAt })),
    };
  });
}

async function outboxLabels(tx: Tx, tenantId: string, rows: { entity: OutboxEntity; localId: string }[]) {
  const out = new Map<string, string>();
  const ids = (e: OutboxEntity) => rows.filter((r) => r.entity === e).map((r) => r.localId);
  const uuid = (xs: string[]) => xs.filter((x) => /^[0-9a-f-]{36}$/i.test(x));
  const o = uuid(ids('order'));
  if (o.length) for (const r of await tx.select({ id: orders.id, n: orders.number }).from(orders).where(and(eq(orders.tenantId, tenantId), inArray(orders.id, o)))) out.set(`order:${r.id}`, `Order ${r.n}`);
  const c = uuid(ids('customer'));
  if (c.length) for (const r of await tx.select({ id: customers.id, n: customers.displayName }).from(customers).where(and(eq(customers.tenantId, tenantId), inArray(customers.id, c)))) out.set(`customer:${r.id}`, `Customer ${r.n}`);
  const p = uuid(ids('product'));
  if (p.length) for (const r of await tx.select({ id: products.id, n: products.name }).from(products).where(and(eq(products.tenantId, tenantId), inArray(products.id, p)))) out.set(`product:${r.id}`, `Product ${r.n}`);
  const pay = uuid(ids('payment'));
  if (pay.length) for (const r of await tx.select({ id: payments.id, n: payments.number, m: payments.method }).from(payments).where(and(eq(payments.tenantId, tenantId), inArray(payments.id, pay)))) out.set(`payment:${r.id}`, `Payment ${r.n} (${r.m})`);
  const rf = uuid(ids('refund'));
  if (rf.length) for (const r of await tx.select({ id: refunds.id, n: refunds.number }).from(refunds).where(and(eq(refunds.tenantId, tenantId), inArray(refunds.id, rf)))) out.set(`refund:${r.id}`, `Refund ${r.n}`);
  for (const g of ids('gift_card')) out.set(`gift_card:${g}`, 'Gift card sale');
  return out;
}

/** A readable name for an outbox record ("Order Q-AUS-00012"), for the sync log. */
export function outboxLabel(db: Db, tenantId: string, entity: OutboxEntity, localId: string) {
  return withTenant(db, tenantId, async (tx) => (await outboxLabels(tx, tenantId, [{ entity, localId }])).get(`${entity}:${localId}`) ?? entity);
}

/** The QuickBooks badge on an order or customer: its link, when it was sent, and the problem if it is stuck. */
export function accountingBadge(db: Db, tenantId: string, kind: 'order' | 'customer', localId: string) {
  return withTenant(db, tenantId, async (tx) => {
    const [conn] = await tx.select({ environment: accountingConnections.environment, status: accountingConnections.status }).from(accountingConnections).where(qbWhere(tenantId)).limit(1);
    if (!conn || conn.status === 'disconnected') return null;
    const entity = kind === 'order' ? 'invoice' : 'customer';
    const [link] = await tx.select().from(accountingLinks).where(and(eq(accountingLinks.tenantId, tenantId), eq(accountingLinks.provider, 'quickbooks'), eq(accountingLinks.entity, entity), eq(accountingLinks.localId, localId))).limit(1);
    const [queued] = await tx.select().from(accountingOutbox).where(and(eq(accountingOutbox.tenantId, tenantId), eq(accountingOutbox.provider, 'quickbooks'), eq(accountingOutbox.entity, kind), eq(accountingOutbox.localId, localId))).limit(1);
    return {
      environment: conn.environment as 'sandbox' | 'production',
      remoteId: link?.remoteId ?? null, syncedAt: link?.syncedAt ?? null,
      state: queued?.attempts ? 'failed' as const : queued ? 'waiting' as const : link ? 'synced' as const : 'not_sent' as const,
      error: queued?.lastError ?? null,
    };
  });
}

// ---- what to send: the records, read whole -----------------------------------------------------------------------

/** The workspace as QuickBooks needs it: company details (for empty CompanyInfo fields), time zone, due-date rule, app link. */
export function accountingProfile(db: Db, tenantId: string) {
  return withTenant(db, tenantId, async (tx) => {
    const [t] = await tx.select().from(tenants).where(eq(tenants.id, tenantId)).limit(1);
    if (!t) throw new OrgError('Workspace not found.', 'not_found');
    const prefs = parsePreferences(t.settings);
    return {
      slug: String(t.slug), name: t.name, legalName: t.legalName, email: t.email ? String(t.email) : null, phone: t.phone, website: t.website,
      address: { line1: t.line1, line2: t.line2, city: t.city, region: t.region, postalCode: t.postalCode, country: t.addressCountry ?? t.country },
      timezone: t.timezone, currency: t.currency,
      balanceDue: prefs.booking.balanceDue, balanceDueDaysBefore: prefs.booking.balanceDueDaysBefore,
    };
  });
}
export type AccountingProfile = Awaited<ReturnType<typeof accountingProfile>>;

export type AddressParts = { line1: string | null; line2: string | null; city: string | null; region: string | null; postalCode: string | null; country: string | null };

/** A customer with its billing address (a saved billing address, else the customer's own) and an event address. */
export function loadAccountingCustomer(db: Db, tenantId: string, customerId: string) {
  return withTenant(db, tenantId, async (tx) => {
    const [c] = await tx.select().from(customers).where(and(eq(customers.tenantId, tenantId), eq(customers.id, customerId))).limit(1);
    if (!c) return null;
    const addrs = await tx.select().from(customerAddresses).where(and(eq(customerAddresses.tenantId, tenantId), eq(customerAddresses.customerId, customerId))).orderBy(asc(customerAddresses.createdAt));
    const pick = (a: typeof addrs[number] | undefined): AddressParts | null => a ? { line1: a.line1, line2: a.line2, city: a.city, region: a.region, postalCode: a.postalCode, country: a.country } : null;
    const own: AddressParts | null = c.line1 || c.city ? { line1: c.line1, line2: c.line2, city: c.city, region: c.region, postalCode: c.postalCode, country: c.country } : null;
    return {
      id: c.id, kind: c.kind, firstName: c.firstName, lastName: c.lastName, companyName: c.companyName, displayName: c.displayName ?? null,
      email: c.email ? String(c.email) : null, phone: c.phone, mobile: c.phoneSecondary, taxExempt: c.taxExempt,
      billing: own ?? pick(addrs.find((a) => a.kind === 'billing')),
      shipping: pick(addrs.find((a) => a.kind === 'event')) ?? own,
    };
  });
}
export type AccountingCustomer = NonNullable<Awaited<ReturnType<typeof loadAccountingCustomer>>>;

export function loadAccountingProduct(db: Db, tenantId: string, productId: string) {
  return withTenant(db, tenantId, async (tx) => {
    const [p] = await tx.select({ p: products, category: productCategories.name }).from(products)
      .leftJoin(productCategories, and(eq(productCategories.tenantId, products.tenantId), eq(productCategories.id, products.categoryId)))
      .where(and(eq(products.tenantId, tenantId), eq(products.id, productId))).limit(1);
    return p ? { id: p.p.id, name: p.p.name, sku: p.p.sku, description: p.p.description, priceCents: p.p.priceStaffedCents, taxable: p.p.taxable, status: p.p.status, category: p.category } : null;
  });
}
export type AccountingProduct = NonNullable<Awaited<ReturnType<typeof loadAccountingProduct>>>;

/** An event order with its lines, payments (for tips and card fees), credits used and the local dates QuickBooks shows. */
export function loadAccountingOrder(db: Db, tenantId: string, orderId: string) {
  return withTenant(db, tenantId, async (tx) => {
    const [o] = await tx.select().from(orders).where(and(eq(orders.tenantId, tenantId), eq(orders.id, orderId))).limit(1);
    if (!o) return null;
    const lines = await tx.select().from(orderLines).where(and(eq(orderLines.tenantId, tenantId), eq(orderLines.orderId, orderId))).orderBy(asc(orderLines.sort));
    const pays = await tx.select().from(payments).where(and(eq(payments.tenantId, tenantId), eq(payments.orderId, orderId))).orderBy(asc(payments.receivedAt));
    const used = await tx.select({ code: credits.code, kind: credits.kind, cents: creditApplications.amountCents }).from(creditApplications)
      .innerJoin(credits, and(eq(credits.tenantId, creditApplications.tenantId), eq(credits.id, creditApplications.creditId)))
      .where(and(eq(creditApplications.tenantId, tenantId), eq(creditApplications.orderId, orderId)));
    const [loc] = await tx.select({ tz: locations.timezone }).from(locations).where(and(eq(locations.tenantId, tenantId), eq(locations.id, o.locationId))).limit(1);
    const [t] = await tx.select({ tz: tenants.timezone }).from(tenants).where(eq(tenants.id, tenantId)).limit(1);
    const tz = loc?.tz ?? t?.tz ?? 'UTC';
    const day = (d: Date) => utcToWallTime(d, tz).date;
    return {
      order: o, lines, payments: pays, creditsUsed: used,
      dates: { booked: day(o.bookedAt ?? o.createdAt), event: day(o.eventStartsAt) },
    };
  });
}
export type AccountingOrder = NonNullable<Awaited<ReturnType<typeof loadAccountingOrder>>>;

/** A payment with its order, and the gift card it came from (a giveaway card is booked as a discount, not a liability). */
export function loadAccountingPayment(db: Db, tenantId: string, paymentId: string) {
  return withTenant(db, tenantId, async (tx) => {
    const [r] = await tx.select({ p: payments, o: orders }).from(payments)
      .innerJoin(orders, and(eq(orders.tenantId, payments.tenantId), eq(orders.id, payments.orderId)))
      .where(and(eq(payments.tenantId, tenantId), eq(payments.id, paymentId))).limit(1);
    if (!r) return null;
    const [card] = await tx.select({ paidBy: giftCards.paidBy, code: giftCards.code }).from(giftCardRedemptions)
      .innerJoin(giftCards, and(eq(giftCards.tenantId, giftCardRedemptions.tenantId), eq(giftCards.id, giftCardRedemptions.giftCardId)))
      .where(and(eq(giftCardRedemptions.tenantId, tenantId), eq(giftCardRedemptions.paymentId, paymentId))).limit(1);
    const [t] = await tx.select({ tz: tenants.timezone }).from(tenants).where(eq(tenants.id, tenantId)).limit(1);
    return { payment: r.p, order: r.o, giftCard: card ? { free: card.paidBy === 'free', last4: card.code.slice(-4) } : null, day: utcToWallTime(r.p.receivedAt, t?.tz ?? 'UTC').date };
  });
}
export type AccountingPayment = NonNullable<Awaited<ReturnType<typeof loadAccountingPayment>>>;

export function loadAccountingRefund(db: Db, tenantId: string, refundId: string) {
  return withTenant(db, tenantId, async (tx) => {
    const [r] = await tx.select({ f: refunds, o: orders }).from(refunds)
      .innerJoin(orders, and(eq(orders.tenantId, refunds.tenantId), eq(orders.id, refunds.orderId)))
      .where(and(eq(refunds.tenantId, tenantId), eq(refunds.id, refundId))).limit(1);
    if (!r) return null;
    const lines = await tx.select({ productId: orderLines.productId, total: orderLines.lineTotalCents }).from(orderLines).where(and(eq(orderLines.tenantId, tenantId), eq(orderLines.orderId, r.o.id)));
    const [t] = await tx.select({ tz: tenants.timezone }).from(tenants).where(eq(tenants.id, tenantId)).limit(1);
    // The refund reverses the order's main item (its biggest product line).
    const main = lines.filter((l) => l.productId).sort((a, b) => b.total - a.total)[0]?.productId ?? null;
    return { refund: r.f, order: r.o, mainProductId: main, day: utcToWallTime(r.f.createdAt, t?.tz ?? 'UTC').date };
  });
}
export type AccountingRefund = NonNullable<Awaited<ReturnType<typeof loadAccountingRefund>>>;

export function loadAccountingGiftCard(db: Db, tenantId: string, id: string) {
  return withTenant(db, tenantId, async (tx) => {
    const [g] = await tx.select().from(giftCards).where(and(eq(giftCards.tenantId, tenantId), eq(giftCards.id, id))).limit(1);
    if (!g) return null;
    const [t] = await tx.select({ tz: tenants.timezone }).from(tenants).where(eq(tenants.id, tenantId)).limit(1);
    return { id: g.id, last4: g.code.slice(-4), cents: g.initialCents, paidBy: g.paidBy, voided: !!g.voidedAt, recipient: g.recipientName, day: utcToWallTime(g.createdAt, t?.tz ?? 'UTC').date };
  });
}
export type AccountingGiftCard = NonNullable<Awaited<ReturnType<typeof loadAccountingGiftCard>>>;

// ---- import from QuickBooks ----------------------------------------------------------------------------------------

/** What an import from QuickBooks matches against: locations, products, customers and what is already linked. */
export function accountingImportContext(db: Db, tenantId: string) {
  return withTenant(db, tenantId, async (tx) => {
    const locs = await tx.select({ id: locations.id, name: locations.name, code: locations.code, timezone: locations.timezone, isPrimary: locations.isPrimary, isActive: locations.isActive })
      .from(locations).where(eq(locations.tenantId, tenantId)).orderBy(desc(locations.isPrimary), asc(locations.createdAt));
    const prods = await tx.select({ id: products.id, name: products.name, status: products.status }).from(products)
      .where(and(eq(products.tenantId, tenantId), eq(products.kind, 'rental'))).orderBy(asc(products.name));
    const links = await tx.select({ entity: accountingLinks.entity, localId: accountingLinks.localId, remoteId: accountingLinks.remoteId }).from(accountingLinks)
      .where(and(eq(accountingLinks.tenantId, tenantId), eq(accountingLinks.provider, 'quickbooks'), inArray(accountingLinks.entity, ['product', 'customer', 'invoice', 'estimate', 'sales_receipt', 'refund', 'credit_memo'])));
    const custs = await tx.select({ id: customers.id, email: customers.email }).from(customers).where(and(eq(customers.tenantId, tenantId), sql`${customers.email} is not null`));
    const numbers = await tx.select({ number: orders.number }).from(orders).where(eq(orders.tenantId, tenantId));
    return {
      locations: locs.filter((l) => l.isActive),
      products: prods.filter((p) => p.status !== 'archived'),
      productByRemote: new Map(links.filter((l) => l.entity === 'product').map((l) => [l.remoteId, l.localId])),
      customerByRemote: new Map(links.filter((l) => l.entity === 'customer').map((l) => [l.remoteId, l.localId])),
      importedRemote: new Set(links.filter((l) => l.entity === 'invoice' || l.entity === 'estimate').map((l) => `${l.entity}:${l.remoteId}`)),
      /** Records Rent Hatch itself made in QuickBooks (gift card sales, refund receipts, credit memos): never imported. */
      madeHere: new Set(links.filter((l) => ['sales_receipt', 'refund', 'credit_memo'].includes(l.entity)).map((l) => `${l.entity}:${l.remoteId}`)),
      customerByEmail: new Map(custs.map((c) => [c.email!.toLowerCase(), c.id])),
      orderNumbers: new Set(numbers.map((n) => n.number)),
    };
  });
}
export type AccountingImportContext = Awaited<ReturnType<typeof accountingImportContext>>;

/** The workspace's preferences (pricing, numbering), for work done outside a request (the QuickBooks import). */
export function getAccountingPrefs(db: Db, tenantId: string) {
  return withTenant(db, tenantId, async (tx) => {
    const [t] = await tx.select({ settings: tenants.settings }).from(tenants).where(eq(tenants.id, tenantId)).limit(1);
    return parsePreferences(t?.settings ?? {});
  });
}
