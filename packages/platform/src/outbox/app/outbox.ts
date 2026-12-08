/**
 * Transactional outbox (plan section 4). A command writes its domain events in the same transaction as
 * its change, so an event exists if and only if the change committed. The worker relays them to
 * subscribers; each subscriber runs at most once per event (outbox_deliveries), and a failing
 * subscriber is retried with backoff without blocking other events.
 */
import { and, eq, sql } from 'drizzle-orm';
import { makeEvent, type EventContract, type EventEnvelope } from '@rental/kernel';
import type { z } from 'zod';
import { withTenant, type AnyDb, type TxOf } from '@rental/platform-db';
type Db = AnyDb;
type Tx = TxOf<AnyDb>;
import { outboxDeliveries, outboxEvents } from '@rental/platform-db/schema';

export type EventActor = EventEnvelope['actor'];

/** Append one event inside the caller's tenant transaction. Returns the event id. */
export async function appendEvent<S extends z.ZodType>(
  tx: Tx,
  tenantId: string,
  contract: EventContract<S>,
  args: { key: string; actor: EventActor; payload: z.input<S> },
): Promise<string> {
  const id = crypto.randomUUID();
  const env = makeEvent(contract, { id, tenantId, key: args.key, actor: args.actor, payload: args.payload });
  await tx.insert(outboxEvents).values({ tenantId, id, name: env.name, key: env.key, payload: env.payload as never, actor: env.actor as never, occurredAt: new Date(env.occurredAt) });
  return id;
}

export type Subscriber = {
  /** Stable name; changing it makes the subscriber see old events again. */
  name: string;
  /** Contract names it wants ("cars.ReservationConfirmed.v1"), or '*' for all. */
  events: readonly string[] | '*';
  handle: (event: EventEnvelope, ctx: { tx: Tx }) => Promise<void>;
  /** Extra transaction-local app.* settings the product's row-level security reads (see withTenant). */
  settings?: Record<string, string>;
};

const subscribers = new Map<string, Subscriber>();

export function subscribe(s: Subscriber): void {
  if (subscribers.has(s.name)) throw new Error(`Subscriber registered twice: ${s.name}`);
  subscribers.set(s.name, s);
}

/** Test helper. */
export function clearSubscribers(): void {
  subscribers.clear();
}

type Row = { tenant_id: string; id: string; name: string; key: string; payload: unknown; actor: EventActor; occurred_at: Date; attempts: number };

/**
 * Relay a batch of pending events (worker, owner connection for the claim; app connection with RLS for
 * the handlers). Claims with SKIP LOCKED so several workers never take the same event.
 */
export async function relayOutbox(owner: Db, app: Db, opts: { limit?: number; now?: Date; tenantId?: string } = {}): Promise<{ published: number; failed: number }> {
  const limit = opts.limit ?? 50;
  let published = 0;
  let failed = 0;
  await owner.transaction(async (otx) => {
    const rows = (await otx.execute(sql`
      select tenant_id, id, name, key, payload, actor, occurred_at, attempts from outbox_events
      where published_at is null and next_attempt_at <= ${opts.now ? sql`${opts.now.toISOString()}::timestamptz` : sql`now()`}
        ${opts.tenantId ? sql`and tenant_id = ${opts.tenantId}::uuid` : sql``}
      order by seq limit ${limit} for no key update skip locked`)) as unknown as Row[];
    for (const r of rows) {
      const env: EventEnvelope = { id: r.id, name: r.name, tenantId: r.tenant_id, key: r.key, payload: r.payload, actor: r.actor, occurredAt: new Date(r.occurred_at).toISOString() };
      const errors: string[] = [];
      for (const s of subscribers.values()) {
        if (s.events !== '*' && !s.events.includes(r.name)) continue;
        try {
          await withTenant(app, r.tenant_id, async (tx) => {
            const claimed = await tx.insert(outboxDeliveries).values({ tenantId: r.tenant_id, eventId: r.id, subscriber: s.name }).onConflictDoNothing().returning();
            if (!claimed.length) return; // already handled
            await s.handle(env, { tx });
          }, { settings: s.settings });
        } catch (e) {
          errors.push(`${s.name}: ${(e as Error).message}`.slice(0, 500));
        }
      }
      if (errors.length) {
        failed++;
        const attempts = r.attempts + 1;
        // 30 s, 1 min, 2 min … capped at 1 hour.
        const delay = Math.min(3600, 30 * 2 ** Math.min(attempts - 1, 7));
        await otx.execute(sql`update outbox_events set attempts = ${attempts}, last_error = ${errors.join(' | ')}, next_attempt_at = now() + make_interval(secs => ${delay})
          where tenant_id = ${r.tenant_id} and id = ${r.id}`);
      } else {
        published++;
        await otx.update(outboxEvents).set({ publishedAt: new Date(), lastError: null }).where(and(eq(outboxEvents.tenantId, r.tenant_id), eq(outboxEvents.id, r.id)));
      }
    }
  });
  return { published, failed };
}
