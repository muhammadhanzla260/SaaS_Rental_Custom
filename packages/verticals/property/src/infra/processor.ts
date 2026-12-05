/**
 * The rent processor port and a test processor. A real processor is a second implementation, chosen
 * against docs/property/money-flow.md section 7 (full amount into trust, its fees billed to operating).
 * Events arrive late, twice or out of order, so handling one is safe to repeat.
 */
import { createHmac, timingSafeEqual } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { z } from 'zod';
import { OrgError, withTenant, type Actor, type Db } from '@rental/db';
import { clearReceiptTx, lockLease, recordReceiptTx, returnReceiptTx } from './rent';

export const processorEventSchema = z.object({
  type: z.enum(['payment.pending', 'payment.settled', 'payment.returned']),
  ref: z.string().min(1).max(100),
  leaseId: z.uuid(),
  amountMinor: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
  currency: z.literal('USD'),
  returnCode: z.string().max(20).optional(),
});
export type ProcessorEvent = z.infer<typeof processorEventSchema>;

export interface RentProcessor {
  readonly id: string;
  /** Verify the signature and read the event. Throws when it cannot be trusted. */
  readWebhook(body: string, signature: string): ProcessorEvent;
}

/** Signs with a shared secret, like real processors do. For tests and local runs only. */
export function testProcessor(secret: string): RentProcessor & { sign(body: string): string } {
  if (secret.length < 16) throw new Error('The test processor needs a secret of at least 16 characters');
  const sign = (body: string) => createHmac('sha256', secret).update(body).digest('hex');
  return {
    id: 'test',
    sign,
    readWebhook(body, signature) {
      const want = Buffer.from(sign(body));
      const got = Buffer.from(signature);
      if (got.length !== want.length || !timingSafeEqual(got, want)) throw new OrgError('Bad signature.', 'forbidden');
      return processorEventSchema.parse(JSON.parse(body));
    },
  };
}

const system: Actor = { type: 'system' };

/** Apply a verified event: payments are detected and posted without anyone typing them. */
export function handleProcessorEvent(db: Db, tenantId: string, gateway: string, event: ProcessorEvent) {
  const e = processorEventSchema.parse(event);
  return withTenant(db, tenantId, async (tx) => {
    // The lease lock makes two deliveries of the same event take turns.
    await lockLease(tx, e.leaseId);
    const receiptId = await recordReceiptTx(tx, tenantId, system, {
      leaseId: e.leaseId, amountMinor: e.amountMinor, method: 'ach',
      idempotencyKey: `${gateway}:${e.ref}`, processor: { gateway, ref: e.ref },
    });
    if (e.type === 'payment.settled') await clearReceiptTx(tx, tenantId, system, receiptId);
    if (e.type === 'payment.returned') await returnReceiptTx(tx, tenantId, system, receiptId, e.returnCode ?? 'UNKNOWN');
    const [r] = await tx.execute<{ status: string }>(sql`select status from property.receipts where id = ${receiptId}`);
    return { receiptId, status: r!.status };
  }, { verticals: 'all' });
}
