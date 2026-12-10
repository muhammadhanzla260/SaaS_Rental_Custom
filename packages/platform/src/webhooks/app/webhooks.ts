/**
 * Gateway webhook events (C3). Stored once per (provider, event id) through definer functions, so a
 * replayed or duplicated webhook is recognised and changes nothing. Events arrive without a workspace;
 * the payment's gateway reference says which workspace they belong to.
 */
import { sql } from 'drizzle-orm';
import type { AnyDb as Db } from '@rental/platform-db';

/** true when this is the first time we see the event. */
export async function recordWebhook(db: Db, provider: string, eventId: string, payload: unknown): Promise<boolean> {
  const [r] = (await db.execute(sql`select app_webhook_record(${provider}, ${eventId}, ${JSON.stringify(payload)}::jsonb) as inserted`)) as unknown as [{ inserted: boolean }];
  return r.inserted;
}

export async function markWebhook(db: Db, provider: string, eventId: string, tenantId: string | null, result: string): Promise<void> {
  await db.execute(sql`select app_webhook_mark(${provider}, ${eventId}, ${tenantId}::uuid, ${result})`);
}

/** Processing failed: let the gateway's next retry process the event again. */
export async function releaseWebhook(db: Db, provider: string, eventId: string): Promise<void> {
  await db.execute(sql`select app_webhook_release(${provider}, ${eventId})`);
}

/** Which workspace owns a gateway payment reference (null when unknown). */
export async function paymentTenant(db: Db, gateway: string, ref: string): Promise<string | null> {
  const [r] = (await db.execute(sql`select app_payment_tenant(${gateway}, ${ref}) as tenant_id`)) as unknown as [{ tenant_id: string | null }];
  return r?.tenant_id ?? null;
}
