/** Repairs reported by a tenant from their portal: a work order the office sees at once, with photos. */
import { sql } from 'drizzle-orm';
import { z } from 'zod';
import type { Db } from '../db';
import { OrgError, type Actor } from '@rental/platform';
import type { UploadedFile } from '@rental/platform';
import { WO_CATEGORIES, createWorkOrderTx } from './maintenance';
import { uploadDocumentTx } from './documents';
import { notifyApproversTx } from './notices';
import { run } from './run';

const requestSchema = z.object({
  title: z.string().trim().min(3, 'Say what needs fixing.').max(200),
  description: z.string().trim().max(4000).nullish(),
  category: z.enum(WO_CATEGORIES).default('general'),
  urgent: z.boolean().default(false),
  entryNote: z.string().trim().max(1000).nullish(),
  permissionToEnter: z.boolean().default(false),
});

/** The tenant reports a repair. Urgent ones go to approvers as emergencies. Up to 3 photos. */
export function tenantRequestRepair(db: Db, tenantId: string, partyId: string, input: z.input<typeof requestSchema>, photos: UploadedFile[] = []) {
  const r = requestSchema.parse(input);
  if (photos.length > 3) throw new OrgError('Add up to 3 photos.', 'invalid');
  return run(db, tenantId, async (tx) => {
    const [lease] = Array.from(await tx.execute<{ id: string; property_id: string }>(sql`select id, property_id from property.leases where tenant_party_id = ${partyId} and status = 'active' order by created_at desc limit 1`));
    if (!lease) throw new OrgError('We could not find your lease. Please call the office.', 'not_found');
    const actor: Actor = { type: 'customer', userId: `tenant:${partyId}` };
    const entry = [r.permissionToEnter ? 'Tenant gives permission to enter when not home.' : 'Tenant wants to be home: call first.', r.entryNote].filter(Boolean).join(' ');
    const wo = await createWorkOrderTx(tx, tenantId, actor, {
      propertyId: lease.property_id, leaseId: lease.id, title: r.title, description: r.description ?? null, category: r.category,
      priority: r.urgent ? 'emergency' : 'normal', source: 'tenant', reportedByParty: partyId, entryNote: entry,
    });
    for (const [i, p] of photos.entries()) {
      if (!p.mime.startsWith('image/')) throw new OrgError('Photos only, please.', 'invalid');
      await uploadDocumentTx(tx, tenantId, actor, { subjectType: 'work_order', subjectId: wo.id, kind: 'photo', title: `Tenant photo ${i + 1}`, shareOwner: true }, p);
    }
    if (!r.urgent) await notifyApproversTx(tx, tenantId, { type: 'prop_approval_needed', key: `tenant-repair:${wo.id}`, path: `/maintenance/${wo.id}`, what: `Repair request ${wo.number} from a tenant: ${r.title}` });
    return wo;
  });
}

/** The tenant's own repair requests and where each stands. */
export function tenantRepairs(db: Db, tenantId: string, partyId: string) {
  return run(db, tenantId, async (tx) => Array.from(await tx.execute<{ id: string; number: string; title: string; status: string; scheduled_on: string | null; reported: string }>(sql`
    select w.id, w.number, w.title, w.status, w.scheduled_on::text, w.created_at::date::text as reported from property.work_orders w
    join property.leases l on l.id = w.lease_id and l.tenant_id = w.tenant_id
    where l.tenant_party_id = ${partyId} order by w.created_at desc limit 20`)));
}
