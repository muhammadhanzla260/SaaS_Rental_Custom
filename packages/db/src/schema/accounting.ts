import { boolean, index, integer, jsonb, pgTable, primaryKey, text, timestamp, uniqueIndex } from 'drizzle-orm/pg-core';
import { createdAt, id, tenantId } from './columns';
import { tenants } from './org';

/** One QuickBooks company per workspace (tokens encrypted; the owner's account choices in settings). */
export const accountingConnections = pgTable(
  'accounting_connections',
  {
    tenantId: tenantId().references(() => tenants.id, { onDelete: 'cascade' }),
    id: id(),
    provider: text('provider').notNull().default('quickbooks'),
    environment: text('environment').notNull().default('sandbox'),
    realmId: text('realm_id').notNull(),
    companyName: text('company_name'),
    accessTokenEnc: text('access_token_enc').notNull(),
    accessExpiresAt: timestamp('access_expires_at', { withTimezone: true }).notNull(),
    refreshTokenEnc: text('refresh_token_enc').notNull(),
    refreshExpiresAt: timestamp('refresh_expires_at', { withTimezone: true }),
    status: text('status').notNull().default('active'),
    settings: jsonb('settings').notNull().default({}),
    connectedAt: timestamp('connected_at', { withTimezone: true }).notNull().defaultNow(),
    lastSyncAt: timestamp('last_sync_at', { withTimezone: true }),
    lastError: text('last_error'),
    /** A sync holds this lease while it runs (0070), so two never send the same record. */
    syncLockUntil: timestamp('sync_lock_until', { withTimezone: true }),
  },
  (t) => [primaryKey({ columns: [t.tenantId, t.id] }), uniqueIndex('accounting_connections_one').on(t.tenantId, t.provider)],
);

/** What became what: a Rent Hatch customer/order/payment/refund and its QuickBooks id (sent once, updated when it changes). */
export const accountingLinks = pgTable(
  'accounting_links',
  {
    tenantId: tenantId().references(() => tenants.id, { onDelete: 'cascade' }),
    id: id(),
    provider: text('provider').notNull().default('quickbooks'),
    entity: text('entity').notNull(),
    localId: text('local_id').notNull(),
    remoteId: text('remote_id').notNull(),
    syncToken: text('sync_token'),
    fingerprint: text('fingerprint'),
    syncedAt: timestamp('synced_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.tenantId, t.id] }), uniqueIndex('accounting_links_once').on(t.tenantId, t.provider, t.entity, t.localId)],
);

/** Every send, in plain words, for the owner's sync log. */
export const accountingSyncLog = pgTable(
  'accounting_sync_log',
  {
    tenantId: tenantId().references(() => tenants.id, { onDelete: 'cascade' }),
    id: id(),
    provider: text('provider').notNull().default('quickbooks'),
    entity: text('entity').notNull(),
    localId: text('local_id'),
    label: text('label'),
    action: text('action').notNull(),
    ok: boolean('ok').notNull(),
    message: text('message'),
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.tenantId, t.id] })],
);

/** What changed and still has to go to QuickBooks (0070): filled by triggers, emptied by the sync. */
export const accountingOutbox = pgTable(
  'accounting_outbox',
  {
    tenantId: tenantId().references(() => tenants.id, { onDelete: 'cascade' }),
    id: id(),
    provider: text('provider').notNull().default('quickbooks'),
    entity: text('entity').$type<'customer' | 'product' | 'order' | 'payment' | 'refund' | 'gift_card'>().notNull(),
    localId: text('local_id').notNull(),
    queuedAt: timestamp('queued_at', { withTimezone: true }).notNull().defaultNow(),
    attempts: integer('attempts').notNull().default(0),
    nextAttemptAt: timestamp('next_attempt_at', { withTimezone: true }).notNull().defaultNow(),
    lastError: text('last_error'),
  },
  (t) => [
    primaryKey({ columns: [t.tenantId, t.id] }),
    uniqueIndex('accounting_outbox_once').on(t.tenantId, t.provider, t.entity, t.localId),
    index('accounting_outbox_due').on(t.tenantId, t.nextAttemptAt),
  ],
);

export type AccountingConnectionRow = typeof accountingConnections.$inferSelect;
