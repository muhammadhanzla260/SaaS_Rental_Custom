/**
 * Emailed links (pay, sign, vendor job, application, agreement) of a closed workspace stop working: the
 * business is gone from Rent Hatch, so nobody may pay, sign or act through it (QA JG-01). A closed
 * workspace's link answers like a link that does not exist. A suspended workspace's links keep working
 * (tenants and owners still owe and pay the business) until the owner decides otherwise.
 */
import { sql } from 'drizzle-orm';
import type { Db } from '../db';
import { run } from './run';

export const LINKS_STOP_WHEN: ReadonlySet<string> = new Set(['closed']);

/** True when this workspace's emailed links may be used. */
export async function linkWorkspaceOpen(db: Db, tenantId: string): Promise<boolean> {
  const [t] = await run(db, tenantId, (tx) => tx.execute<{ status: string }>(sql`select status from public.tenants where id = ${tenantId}`));
  return !!t && !LINKS_STOP_WHEN.has(t.status);
}

/** A token lookup result, or null when its workspace is closed. */
export async function openLinkOnly<T extends { tenant_id: string } | { tenantId: string }>(db: Db, r: T | null | undefined): Promise<T | null> {
  if (!r) return null;
  const id = 'tenant_id' in r ? r.tenant_id : r.tenantId;
  return (await linkWorkspaceOpen(db, id)) ? r : null;
}
