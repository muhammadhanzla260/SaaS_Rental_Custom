/**
 * Vendors: the plumbers, electricians and cleaners who do the work. A vendor is a person or company in
 * the contact list with the 'vendor' role, plus their trade, licence, insurance expiry and W-9 status.
 * Whether a vendor needs current insurance for new jobs, and a W-9 before being paid, are settings.
 */
import { sql } from 'drizzle-orm';
import { z } from 'zod';
import type { Db, Tx } from '../db';
import { audit, OrgError, type Actor } from '@rental/platform';
import { P } from '../domain/settings';
import { settingTx } from './config';
import { run, today } from './run';

export const W9_STATUSES = ['missing', 'requested', 'received'] as const;
const who = (a: Actor) => a.userId ?? a.type;
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use a date like 2027-03-31.');

const vendorSchema = z.object({
  partyId: z.uuid(),
  trade: z.string().trim().min(1, 'Enter the trade, like Plumbing.').max(80),
  licenseNumber: z.string().trim().max(80).nullish().transform((v) => v || null),
  insuranceExpiresOn: date.nullish().or(z.literal('')).transform((v) => v || null),
  w9Status: z.enum(W9_STATUSES).default('missing'),
  taxIdLast4: z.string().trim().regex(/^\d{4}$/, 'Enter the last 4 digits only.').nullish().or(z.literal('')).transform((v) => v || null),
  gets1099: z.boolean().default(true),
  notes: z.string().trim().max(2000).nullish().transform((v) => v || null),
  active: z.boolean().default(true),
});

/** Add a vendor, or change one. The contact must already exist. */
export function saveVendor(db: Db, tenantId: string, actor: Actor, input: z.input<typeof vendorSchema>) {
  return run(db, tenantId, async (tx) => {
    const v = vendorSchema.parse(input);
    if (actor.type !== 'user' || !actor.userId) throw new OrgError('A team member must do this.', 'forbidden');
    const [c] = await tx.execute(sql`select 1 from public.customers where id = ${v.partyId}`);
    if (!c) throw new OrgError('Contact not found.', 'not_found');
    await tx.execute(sql`insert into platform.party_roles (tenant_id, party_id, role, created_by) values (${tenantId}, ${v.partyId}, 'vendor', ${who(actor)})
      on conflict (tenant_id, party_id, role) do update set until = null`);
    const [row] = await tx.execute<{ created: boolean }>(sql`
      insert into property.vendors (tenant_id, party_id, trade, license_number, insurance_expires_on, w9_status, tax_id_last4, gets_1099, notes, active, created_by)
      values (${tenantId}, ${v.partyId}, ${v.trade}, ${v.licenseNumber}, ${v.insuranceExpiresOn}, ${v.w9Status}, ${v.taxIdLast4}, ${v.gets1099}, ${v.notes}, ${v.active}, ${who(actor)})
      on conflict (tenant_id, party_id) do update set trade = excluded.trade, license_number = excluded.license_number,
        insurance_expires_on = excluded.insurance_expires_on, w9_status = excluded.w9_status, tax_id_last4 = excluded.tax_id_last4,
        gets_1099 = excluded.gets_1099, notes = excluded.notes, active = excluded.active, updated_by = ${who(actor)}, updated_at = now()
      returning (xmax = 0) as created`);
    await audit(tx, tenantId, actor, { type: 'vendor', id: v.partyId }, row!.created ? 'vendor.added' : 'vendor.updated', { ...v, taxIdLast4: v.taxIdLast4 ? '****' : null });
    return v.partyId;
  });
}

export type InsuranceState = 'ok' | 'expiring' | 'expired' | 'missing';
export type VendorRow = {
  partyId: string; name: string; email: string | null; phone: string | null; trade: string; licenseNumber: string | null; insuranceExpiresOn: string | null;
  insurance: InsuranceState; w9Status: (typeof W9_STATUSES)[number]; taxIdLast4: string | null; gets1099: boolean; notes: string | null; active: boolean; documents: number;
};

/** Every vendor, active first, with where their insurance stands. */
export function listVendors(db: Db, tenantId: string) {
  return run(db, tenantId, async (tx) => {
    const alert = await settingTx(tx, P.insuranceAlertDays);
    return Array.from(await tx.execute<VendorRow>(sql`
      select v.party_id as "partyId", c.display_name as name, c.email::text as email, c.phone, v.trade, v.license_number as "licenseNumber",
        v.insurance_expires_on::text as "insuranceExpiresOn",
        case when v.insurance_expires_on is null then 'missing' when v.insurance_expires_on < current_date then 'expired'
          when v.insurance_expires_on <= current_date + ${alert}::int then 'expiring' else 'ok' end as insurance,
        v.w9_status as "w9Status", v.tax_id_last4 as "taxIdLast4", v.gets_1099 as "gets1099", v.notes, v.active,
        (select count(*)::int from property.documents d where d.subject_type = 'vendor' and d.subject_id = v.party_id and d.removed_at is null) as documents
      from property.vendors v join public.customers c on c.id = v.party_id and c.tenant_id = v.tenant_id
      order by v.active desc, c.display_name limit 1000`));
  });
}

/**
 * Why this vendor cannot take a new job or be paid right now, or null when they can. Used by work orders
 * and vendor payments; the rules follow the workspace settings.
 */
export async function vendorBlockTx(tx: Tx, partyId: string, purpose: 'job' | 'payment'): Promise<string | null> {
  const [v] = await tx.execute<{ active: boolean; ins: string | null; w9: string; name: string }>(sql`
    select v.active, v.insurance_expires_on::text as ins, v.w9_status as w9, c.display_name as name
    from property.vendors v join public.customers c on c.id = v.party_id and c.tenant_id = v.tenant_id where v.party_id = ${partyId}`);
  if (!v) return 'This contact is not set up as a vendor.';
  if (!v.active) return `${v.name} is marked inactive.`;
  if (purpose === 'job' && (await settingTx(tx, P.vendorInsuranceRequired)) && (!v.ins || v.ins < (await today(tx)))) {
    return v.ins ? `${v.name}'s insurance expired on ${v.ins}.` : `${v.name} has no insurance on file.`;
  }
  if (purpose === 'payment' && (await settingTx(tx, P.vendorW9Required)) && v.w9 !== 'received') return `${v.name} has not sent a W-9.`;
  return null;
}

/** Vendors whose insurance has lapsed or lapses within the alert window: for the daily alerts. */
export async function insuranceDueTx(tx: Tx) {
  const days = await settingTx(tx, P.insuranceAlertDays);
  if (days <= 0) return [];
  return Array.from(await tx.execute<{ party_id: string; name: string; expires: string; expired: boolean }>(sql`
    select v.party_id, c.display_name as name, v.insurance_expires_on::text as expires, v.insurance_expires_on < current_date as expired
    from property.vendors v join public.customers c on c.id = v.party_id and c.tenant_id = v.tenant_id
    where v.active and v.insurance_expires_on is not null and v.insurance_expires_on <= current_date + ${days}::int`));
}
