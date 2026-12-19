/**
 * C3 money on the shared commerce context (migration 0050): gateway payments and refunds, the
 * append-only ledger, gateway webhook events and issued documents. Constraints, RLS, immutability
 * and the balance check live in the migration. Amounts are minor units of the row's currency.
 */
import { bigint, boolean, integer, jsonb, pgTable, primaryKey, text, timestamp, uuid, date } from 'drizzle-orm/pg-core';
import { id, tenantId } from './columns';
import { tenants } from './org';

export type PaymentPurpose = 'rental' | 'deposit' | 'extension' | 'damage' | 'tolls' | 'fines' | 'fees' | 'other';
export type PaymentMethod = 'card' | 'cash' | 'bank_transfer' | 'broker' | 'corporate';
export type PaymentKind = 'charge' | 'hold';
export type GatewayPaymentStatus = 'pending' | 'requires_action' | 'authorized' | 'succeeded' | 'voided' | 'refunded' | 'partially_refunded' | 'failed';

export const gatewayPayments = pgTable(
  'gateway_payments',
  {
    tenantId: tenantId().references(() => tenants.id, { onDelete: 'cascade' }),
    id: id(),
    orderId: uuid('order_id').notNull(),
    gateway: text('gateway').notNull(),
    purpose: text('purpose').$type<PaymentPurpose>().notNull(),
    method: text('method').$type<PaymentMethod>().notNull(),
    kind: text('kind').$type<PaymentKind>().notNull(),
    status: text('status').$type<GatewayPaymentStatus>().notNull().default('pending'),
    amount: bigint('amount', { mode: 'number' }).notNull(),
    captured: bigint('captured', { mode: 'number' }).notNull().default(0),
    refunded: bigint('refunded', { mode: 'number' }).notNull().default(0),
    /** Deposits: the part applied to what the customer owes (migration 0055). */
    applied: bigint('applied', { mode: 'number' }).notNull().default(0),
    currency: text('currency').notNull(),
    gatewayRef: text('gateway_ref'),
    idempotencyKey: text('idempotency_key').notNull(),
    cardBrand: text('card_brand'),
    cardLast4: text('card_last4'),
    cardCountry: text('card_country'),
    threeDs: text('three_ds'),
    holdExpiresAt: timestamp('hold_expires_at', { withTimezone: true }),
    releaseAfter: date('release_after'),
    receiptNumber: text('receipt_number'),
    failureReason: text('failure_reason'),
    createdByUserId: text('created_by_user_id'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.tenantId, t.id] })],
);

export const gatewayRefunds = pgTable(
  'gateway_refunds',
  {
    tenantId: tenantId().references(() => tenants.id, { onDelete: 'cascade' }),
    id: id(),
    paymentId: uuid('payment_id').notNull(),
    amount: bigint('amount', { mode: 'number' }).notNull(),
    currency: text('currency').notNull(),
    reason: text('reason').notNull(),
    gatewayRefundRef: text('gateway_refund_ref'),
    idempotencyKey: text('idempotency_key').notNull(),
    createdByUserId: text('created_by_user_id'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.tenantId, t.id] })],
);

export const LEDGER_ACCOUNTS = [
  'cash:gateway', 'cash:till', 'cash:bank',
  'receivable:customer', 'receivable:company', 'receivable:broker', 'receivable:insurer',
  'revenue:rental', 'revenue:fees', 'revenue:damage',
  'tax:vat_payable',
  'liability:deposit', 'liability:customer_credit',
  'passthrough:fines', 'passthrough:tolls',
] as const;
export type LedgerAccount = (typeof LEDGER_ACCOUNTS)[number];

export const ledgerEntries = pgTable(
  'ledger_entries',
  {
    tenantId: tenantId().references(() => tenants.id, { onDelete: 'cascade' }),
    id: id(),
    seq: bigint('seq', { mode: 'number' }).generatedAlwaysAsIdentity(),
    entryGroup: uuid('entry_group').notNull(),
    orderId: uuid('order_id'),
    account: text('account').$type<LedgerAccount>().notNull(),
    debit: bigint('debit', { mode: 'number' }).notNull().default(0),
    credit: bigint('credit', { mode: 'number' }).notNull().default(0),
    currency: text('currency').notNull(),
    memo: text('memo').notNull(),
    sourceType: text('source_type').notNull(),
    sourceId: uuid('source_id'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.tenantId, t.id] })],
);

export const webhookEvents = pgTable('webhook_events', {
  id: uuid('id').primaryKey().defaultRandom(),
  provider: text('provider').notNull(),
  eventId: text('event_id').notNull(),
  receivedAt: timestamp('received_at', { withTimezone: true }).notNull().defaultNow(),
  payload: jsonb('payload').notNull(),
  tenantId: uuid('tenant_id'),
  processedAt: timestamp('processed_at', { withTimezone: true }),
  result: text('result'),
  /** Lease for processing; a retry re-claims an event that was never processed (0056). */
  claimedAt: timestamp('claimed_at', { withTimezone: true }).notNull().defaultNow(),
});

export type IssuedDocumentKind = 'tax_invoice' | 'credit_note' | 'receipt';
export type DocumentParty = { name: string; legalName?: string | null; taxId?: string | null; address?: string | null; email?: string | null; phone?: string | null };
export type DocumentLine = { code: string; label: string; quantity: number; unit: number | null; net: number; tax: number; gross: number; taxable: boolean };

export const issuedDocuments = pgTable(
  'issued_documents',
  {
    tenantId: tenantId().references(() => tenants.id, { onDelete: 'cascade' }),
    id: id(),
    number: text('number').notNull(),
    kind: text('kind').$type<IssuedDocumentKind>().notNull(),
    orderId: uuid('order_id').notNull(),
    correctsId: uuid('corrects_id'),
    paymentId: uuid('payment_id'),
    issuedAt: timestamp('issued_at', { withTimezone: true }).notNull().defaultNow(),
    currency: text('currency').notNull(),
    seller: jsonb('seller').$type<DocumentParty>().notNull(),
    buyer: jsonb('buyer').$type<DocumentParty>().notNull(),
    lines: jsonb('lines').$type<DocumentLine[]>().notNull(),
    net: bigint('net', { mode: 'number' }).notNull(),
    tax: bigint('tax', { mode: 'number' }).notNull(),
    gross: bigint('gross', { mode: 'number' }).notNull(),
    taxRateBp: integer('tax_rate_bp').notNull().default(0),
    pricesIncludeTax: boolean('prices_include_tax').notNull().default(false),
    contentHash: text('content_hash').notNull(),
    createdByUserId: text('created_by_user_id'),
  },
  (t) => [primaryKey({ columns: [t.tenantId, t.id] })],
);
