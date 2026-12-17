/** Repairs reported by a tenant from their portal: a work order the office sees at once, with photos. */
import { sql } from 'drizzle-orm';
import { z } from 'zod';
import type { Db } from '../db';
import { OrgError, type Actor } from '@rental/platform';
import type { UploadedFile } from '@rental/platform';
import { WO_CATEGORIES, createWorkOrderTx, loadWorkOrderTx, tellRepairTenantTx } from './maintenance';
import { uploadDocumentTx } from './documents';
import { notifyApproversTx } from './notices';
import { asPortal } from './portal';
import { run } from './run';

const requestSchema = z.object({
  title: z.string().trim().min(3, 'Say what needs fixing.').max(200),
  description: z.string().trim().max(4000).nullish(),
  category: z.enum(WO_CATEGORIES).default('general'),
  urgent: z.boolean().default(false),
  entryNote: z.string().trim().max(1000).nullish(),
  permissionToEnter: z.boolean().default(false),
  /** Made by the phone once per form: sending the same form again (bad signal) never makes a second ticket. */
  requestKey: z.uuid().nullish(),
});
export const REPAIR_PHOTOS_MAX = 3;

/** The tenant reports a repair with 1 to 3 photos. Ones they call urgent alert the office as emergencies; the office then decides. */
export function tenantRequestRepair(db: Db, tenantId: string, partyId: string, input: z.input<typeof requestSchema>, photos: UploadedFile[]) {
  const r = requestSchema.parse(input);
  if (!photos.length) throw new OrgError('Take a photo of the problem first.', 'invalid');
  if (photos.length > REPAIR_PHOTOS_MAX) throw new OrgError(`Add up to ${REPAIR_PHOTOS_MAX} photos.`, 'invalid');
  return run(db, tenantId, async (tx) => {
    const [lease] = Array.from(await tx.execute<{ id: string; property_id: string }>(sql`select id, property_id from property.leases where tenant_party_id = ${partyId} and status = 'active' order by created_at desc limit 1`));
    if (!lease) throw new OrgError('We could not find your lease. Please call the office.', 'not_found');
    if (r.requestKey) {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${'repair/' + r.requestKey}, 0))`);
      const [sent] = await tx.execute<{ id: string; number: string }>(sql`select id, number from property.work_orders where request_key = ${r.requestKey} and reported_by_party = ${partyId}`);
      if (sent) return sent;
    }
    const actor: Actor = { type: 'customer', userId: `tenant:${partyId}` };
    const entry = [r.permissionToEnter ? 'Tenant gives permission to enter when not home.' : 'Tenant wants to be home: call first.', r.entryNote].filter(Boolean).join(' ');
    const wo = await createWorkOrderTx(tx, tenantId, actor, {
      propertyId: lease.property_id, leaseId: lease.id, title: r.title, description: r.description ?? null, category: r.category,
      priority: r.urgent ? 'emergency' : 'normal', source: 'tenant', reportedByParty: partyId, entryNote: entry, requestKey: r.requestKey ?? null,
    });
    for (const [i, p] of photos.entries()) {
      if (!p.mime.startsWith('image/')) throw new OrgError('Photos only, please.', 'invalid');
      await uploadDocumentTx(tx, tenantId, actor, { subjectType: 'work_order', subjectId: wo.id, kind: 'photo', title: `Tenant photo ${i + 1}`, shareOwner: true }, p);
    }
    if (!r.urgent) await notifyApproversTx(tx, tenantId, { type: 'prop_approval_needed', key: `tenant-repair:${wo.id}`, path: `/maintenance/${wo.id}`, what: `Repair request ${wo.number} from a tenant: ${r.title}` });
    await tellRepairTenantTx(tx, tenantId, await loadWorkOrderTx(tx, wo.id), 'was received. We will check it and tell you what happens next', 'received');
    return wo;
  });
}

/** The tenant's own repair requests and where each stands. */
export function tenantRepairs(db: Db, tenantId: string, partyId: string) {
  return run(db, tenantId, async (tx) => Array.from(await tx.execute<{ id: string; number: string; title: string; status: string; checked: boolean; scheduled_on: string | null; reported: string }>(sql`
    select w.id, w.number, w.title, w.status, (w.acknowledged_at is not null) as checked, w.scheduled_on::text, w.created_at::date::text as reported from property.work_orders w
    join property.leases l on l.id = w.lease_id and l.tenant_id = w.tenant_id
    where l.tenant_party_id = ${partyId} order by w.created_at desc limit 20`)));
}

/** One repair for the tenant who reported it: where it stands and the news meant for them. Never the cost. */
export function tenantRepair(db: Db, tenantId: string, partyId: string, id: string) {
  return asPortal(db, tenantId, 'tenant', partyId, async (tx) => {
    const [w] = await tx.execute<{ id: string; number: string; title: string; description: string | null; status: string; checked: boolean; scheduled_on: string | null; reported: string; confirmed: string | null; cancel_reason: string | null }>(sql`
      select id, number, title, description, status, (acknowledged_at is not null) as checked, scheduled_on::text, created_at::date::text as reported, tenant_confirmation as confirmed, cancel_reason
      from property.work_orders where id = ${z.uuid().parse(id)}`);
    if (!w) return null;
    const events = Array.from(await tx.execute<{ id: string; body: string; at: string }>(sql`select id, body, created_at::text as at from property.work_order_events
      where work_order_id = ${id} and visible_to_tenant order by created_at, id`));
    return { ...w, events };
  });
}
