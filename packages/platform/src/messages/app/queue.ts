/** The message queue (platform messages table): every product queues here; its worker sends. */
import { sql } from 'drizzle-orm';
import type { AnyDb, TxOf } from '@rental/platform-db';
import { messages } from '@rental/platform-db/schema';

type Tx = TxOf<AnyDb>;

export type Enqueue = {
  key: string;
  /** The product's message type key (events: MESSAGE_TYPES, property: its own). */
  type: string;
  channel: 'email' | 'sms';
  orderId?: string | null;
  locationId?: string | null;
  audience?: 'customer' | 'contact' | 'office';
  toAddress?: string | null;
  toName?: string | null;
  scheduledFor?: Date;
  meta?: Record<string, unknown>;
  /** Already decided not to send (no address, opted out): logged as skipped with the reason. */
  skip?: string | null;
};

/** Add a message unless one with the same key exists. Returns the new row, or null for a duplicate. */
export async function enqueueMessage(tx: Tx, tenantId: string, m: Enqueue) {
  const [row] = await tx
    .insert(messages)
    .values({
      tenantId, idempotencyKey: m.key, type: m.type, channel: m.channel, orderId: m.orderId ?? null, locationId: m.locationId ?? null,
      audience: m.audience ?? 'customer', toAddress: m.toAddress ?? null, toName: m.toName ?? null, scheduledFor: m.scheduledFor ?? new Date(),
      meta: m.meta ?? {}, status: m.skip ? 'skipped' : 'queued', lastError: m.skip ?? null,
    })
    // Same key again: a row cancelled by an earlier re-plan comes back (a rule changed and changed back);
    // anything queued, sent or skipped is left alone, so a message can never go out twice.
    .onConflictDoUpdate({
      target: [messages.tenantId, messages.idempotencyKey],
      set: { status: m.skip ? 'skipped' : 'queued', lastError: m.skip ?? null, scheduledFor: m.scheduledFor ?? new Date(), updatedAt: new Date() },
      setWhere: sql`${messages.status} = 'cancelled'`,
    })
    .returning();
  return row ?? null;
}
