/**
 * The rent processor port and a test processor. A real processor is a second implementation, chosen
 * against docs/property/money-flow.md section 7 (full amount into trust, its fees billed to operating).
 * Events arrive late, twice or out of order, so handling one is safe to repeat.
 */
import { createHmac, timingSafeEqual } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { z } from 'zod';
import type { Db, Tx } from '../db';
import { OrgError, type Actor } from '@rental/platform';
import { run } from './run';
import { clearReceiptTx, lockLease, recordReceiptTx, returnReceiptTx } from './rent';

export const processorEventSchema = z.object({
  /** failed: refused before any money moved (a declined card, a debit that never started): no receipt, no fee. */
  type: z.enum(['payment.pending', 'payment.settled', 'payment.returned', 'payment.failed']),
  ref: z.string().min(1).max(100),
  /** Rent names its lease; an owner's payment names the request it answers, an application fee its application. Exactly one of them. */
  leaseId: z.uuid().optional(),
  contributionId: z.uuid().optional(),
  applicationId: z.uuid().optional(),
  amountMinor: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
  currency: z.literal('USD'),
  returnCode: z.string().max(20).optional(),
  /** How the tenant paid. Older and test events carry none: that means a bank transfer. */
  method: z.enum(['ach', 'card']).default('ach'),
  /** The processor holds another amount than we asked for: never recorded as paid, a person looks. */
  mismatch: z.string().max(200).optional(),
}).refine((e) => [e.leaseId, e.contributionId, e.applicationId].filter(Boolean).length === 1, 'Name the lease, the owner request or the application');
export type ProcessorEvent = z.input<typeof processorEventSchema>;

/** Money going back: a refund, or a chargeback (the payer asked their bank to take it back). */
export const takebackEventSchema = z.object({
  takeback: z.enum(['refund', 'dispute']),
  /** The processor's id for the refund or chargeback, and for the payment it belongs to. */
  ref: z.string().min(1).max(120),
  intent: z.string().min(1).max(120),
  amountMinor: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
  /** warning: the bank only asks, nothing is taken yet. */
  status: z.enum(['pending', 'done', 'failed', 'warning', 'open', 'won', 'lost']),
  reason: z.string().max(500).optional(),
  dueBy: z.iso.datetime().optional(),
  /** Our own id, when we asked for the refund. */
  refundId: z.uuid().optional(),
});
export type TakebackEvent = z.infer<typeof takebackEventSchema>;

export interface RentProcessor {
  readonly id: string;
  /**
   * Verify the signature and read the event. Throws when it cannot be trusted. Returns null for an
   * event that is not about rent (a processor sends many kinds); the caller acknowledges and ignores it.
   */
  readWebhook(body: string, signature: string): ProcessorEvent | TakebackEvent | null | Promise<ProcessorEvent | TakebackEvent | null>;
}

/** Signs with a shared secret, like real processors do. For tests and local runs only. */
export function testProcessor(secret: string): Omit<RentProcessor, 'readWebhook'> & { sign(body: string): string; readWebhook(body: string, signature: string): ProcessorEvent | TakebackEvent } {
  if (secret.length < 16) throw new Error('The test processor needs a secret of at least 16 characters');
  const sign = (body: string) => createHmac('sha256', secret).update(body).digest('hex');
  return {
    id: 'test',
    sign,
    readWebhook(body, signature) {
      const want = Buffer.from(sign(body));
      const got = Buffer.from(signature);
      if (got.length !== want.length || !timingSafeEqual(got, want)) throw new OrgError('Bad signature.', 'forbidden');
      const e = JSON.parse(body) as object;
      return 'takeback' in e ? takebackEventSchema.parse(e) : processorEventSchema.parse(e);
    },
  };
}

const system: Actor = { type: 'system' };

/** Apply a verified event: payments are detected and posted without anyone typing them. */
export async function handleProcessorEvent(db: Db, tenantId: string, gateway: string, event: ProcessorEvent) {
  const parsed = processorEventSchema.parse(event);
  if (!parsed.leaseId) throw new OrgError('Not a rent payment.', 'invalid');
  let e = { ...parsed, leaseId: parsed.leaseId };
  if (parsed.type === 'payment.failed') {
    // QA F-61: a refusal is a bounce only when the money was already reported on its way (a receipt exists).
    const [had] = await run(db, tenantId, (tx) => tx.execute<{ id: string; status: string }>(sql`select id, status from property.receipts where idempotency_key = ${`${gateway}:${parsed.ref}`}`));
    if (!had) return { receiptId: null as string | null, status: 'failed', reason: parsed.returnCode ?? 'declined' };
    // QA JG-01: once the money settled, a "failed" is late or out-of-order news (Stripe can deliver events in
    // any order), not a bounce; only a bank return ("payment.returned") takes settled money back.
    if (had.status !== 'pending') return { receiptId: had.id as string | null, status: had.status, reason: undefined as string | undefined };
    e = { ...e, type: 'payment.returned' };
  }
  const record = (tx: Tx) => recordReceiptTx(tx, tenantId, system, {
    leaseId: e.leaseId, amountMinor: e.amountMinor, method: e.method,
    idempotencyKey: `${gateway}:${e.ref}`, processor: { gateway, ref: e.ref },
  });
  // A bounce can be the first thing heard about a payment. The allocation check runs when a transaction
  // commits and refuses a receipt that is already returned, so the payment is recorded and committed first.
  if (e.type === 'payment.returned') {
    await run(db, tenantId, async (tx) => {
      await lockLease(tx, e.leaseId);
      await record(tx);
    });
  }
  return run(db, tenantId, async (tx) => {
    // The lease lock makes two deliveries of the same event take turns.
    await lockLease(tx, e.leaseId);
    const receiptId = await record(tx);
    if (e.type === 'payment.settled') await clearReceiptTx(tx, tenantId, system, receiptId);
    if (e.type === 'payment.returned') await returnReceiptTx(tx, tenantId, system, receiptId, e.returnCode ?? 'UNKNOWN');
    const [r] = await tx.execute<{ status: string }>(sql`select status from property.receipts where id = ${receiptId}`);
    return { receiptId: receiptId as string | null, status: r!.status, reason: undefined as string | undefined };
  });
}
