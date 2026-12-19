/**
 * Owner leads (M&G plan page 1): every owner who asks about management, from the first inquiry through
 * the consultation and proposal to a signed agreement, or lost with a reason. A signed lead becomes an
 * owner record, ready to pick when the property is added. After the first clean statement or a lease-up,
 * the team is reminded to ask that owner for a referral.
 */
import { sql } from 'drizzle-orm';
import { z } from 'zod';
import { customerSchema } from '@rental/kernel';
import { addPartyRoleTx } from '../books/party-roles';
import type { Db, Tx } from '../db';
import { type Actor, audit, createCustomerTx, OrgError } from '@rental/platform';
import { notifyApproversTx } from './notices';
import { run } from './run';

export const LEAD_STAGES = ['inquiry', 'consultation', 'proposal', 'signed', 'lost'] as const;
export type LeadStage = (typeof LEAD_STAGES)[number];
export const LEAD_SOURCES = ['agent', 'investor', 'existing', 'website', 'other'] as const;
export const LEAD_STAGE_LABELS: Record<LeadStage, string> = { inquiry: 'New inquiry', consultation: 'Consultation', proposal: 'Proposal sent', signed: 'Agreement signed', lost: 'Lost' };
export const LEAD_SOURCE_LABELS: Record<(typeof LEAD_SOURCES)[number], string> = { agent: 'Agent referral', investor: 'Local investor', existing: 'Existing owner', website: 'Website form', other: 'Other' };

const rows = async <T>(tx: Tx, q: ReturnType<typeof sql>) => Array.from(await tx.execute(q)) as T[];
const member = (actor: Actor) => {
  if (actor.type !== 'user' || !actor.userId) throw new OrgError('A team member must do this.', 'forbidden');
  return actor.userId;
};

const leadSchema = z.object({
  name: z.string().trim().min(2, 'Enter the owner\'s name.').max(120),
  email: z.email('Enter a valid email.').max(200).optional().or(z.literal('').transform(() => undefined)),
  phone: z.string().trim().max(40).optional(),
  propertyAddress: z.string().trim().max(300).optional(),
  homes: z.number().int().min(1).max(500).default(1),
  source: z.enum(LEAD_SOURCES).default('other'),
  referredBy: z.string().trim().max(120).optional(),
  rentEstimateMinor: z.number().int().min(0).max(100_000_00).nullish(),
  notes: z.string().trim().max(4000).optional(),
}).refine((l) => l.email || l.phone, { message: 'Enter an email or a phone number.', path: ['email'] });

export type OwnerLead = {
  id: string; name: string; email: string | null; phone: string | null; propertyAddress: string | null; homes: number; source: string; referredBy: string | null;
  stage: LeadStage; rentEstimate: string | null; notes: string | null; lostReason: string | null; ownerPartyId: string | null; createdAt: string;
  consultationAt: string | null; proposalAt: string | null; signedAt: string | null; lostAt: string | null; referralAskedAt: string | null; referralDue: boolean;
};

async function insertLeadTx(tx: Tx, tenantId: string, by: string, l: z.output<typeof leadSchema>) {
  const [row] = await rows<{ id: string }>(tx, sql`insert into property.owner_leads (tenant_id, name, email, phone, property_address, homes, source, referred_by, rent_estimate_minor, notes, created_by)
    values (${tenantId}, ${l.name}, ${l.email ?? null}, ${l.phone || null}, ${l.propertyAddress || null}, ${l.homes}, ${l.source}, ${l.referredBy || null}, ${l.rentEstimateMinor ?? null}, ${l.notes || null}, ${by}) returning id`);
  return row!.id;
}

export function createOwnerLead(db: Db, tenantId: string, actor: Actor, input: z.input<typeof leadSchema>) {
  return run(db, tenantId, async (tx) => {
    const by = member(actor);
    const id = await insertLeadTx(tx, tenantId, by, leadSchema.parse(input));
    await audit(tx, tenantId, actor, { type: 'owner_lead', id }, 'owner_lead.created');
    return id;
  });
}

/** The public owner inquiry form. Returns null when the workspace does not exist or has no property management. */
export async function submitOwnerInquiry(db: Db, slug: string, input: z.input<typeof leadSchema>) {
  if (!/^[a-z0-9-]{1,60}$/.test(slug)) return null;
  const [t] = await db.execute<{ id: string | null }>(sql`select app_tenant_id_by_slug(${slug}) as id`);
  const tenantId = t?.id;
  if (!tenantId) return null;
  const l = leadSchema.parse({ ...input, source: 'website' });
  return run(db, tenantId, async (tx) => {
    const [on] = await rows<{ on: boolean }>(tx, sql`select 'property' = any(verticals) as on from public.tenants where id = ${tenantId}`);
    if (!on?.on) return null;
    const id = await insertLeadTx(tx, tenantId, 'website', l);
    await audit(tx, tenantId, { type: 'customer' }, { type: 'owner_lead', id }, 'owner_lead.inquiry');
    await notifyApproversTx(tx, tenantId, { type: 'prop_deadline', key: `owner-lead:${id}`, what: `New owner inquiry from ${l.name}${l.propertyAddress ? ` about ${l.propertyAddress}` : ''}`, path: '/owner-leads' });
    return id;
  });
}

export function publicOwnerPage(db: Db, slug: string) {
  if (!/^[a-z0-9-]{1,60}$/.test(slug)) return Promise.resolve(null);
  return db.execute<{ id: string | null }>(sql`select app_tenant_id_by_slug(${slug}) as id`).then(([t]) => {
    if (!t?.id) return null;
    return run(db, t.id, async (tx) => {
      const [w] = await rows<{ name: string; phone: string | null; email: string | null; on: boolean }>(tx, sql`select name, phone, email::text as email, 'property' = any(verticals) as on from public.tenants where id = ${t.id}`);
      return w?.on ? { business: w.name, phone: w.phone, email: w.email } : null;
    });
  });
}

export function listOwnerLeads(db: Db, tenantId: string): Promise<OwnerLead[]> {
  return run(db, tenantId, (tx) => rows<OwnerLead>(tx, sql`
    select o.id, o.name, o.email, o.phone, o.property_address as "propertyAddress", o.homes, o.source, o.referred_by as "referredBy", o.stage,
      o.rent_estimate_minor::text as "rentEstimate", o.notes, o.lost_reason as "lostReason", o.owner_party_id as "ownerPartyId", to_char(o.created_at, 'YYYY-MM-DD') as "createdAt",
      to_char(o.consultation_at, 'YYYY-MM-DD') as "consultationAt", to_char(o.proposal_at, 'YYYY-MM-DD') as "proposalAt", to_char(o.signed_at, 'YYYY-MM-DD') as "signedAt",
      to_char(o.lost_at, 'YYYY-MM-DD') as "lostAt", to_char(o.referral_asked_at, 'YYYY-MM-DD') as "referralAskedAt",
      -- Time to ask for a referral: signed, not asked yet, and a statement has gone out or a lease was signed on one of their homes.
      (o.stage = 'signed' and o.referral_asked_at is null and o.owner_party_id is not null and (
        exists (select 1 from property.owner_statements s where s.owner_party_id = o.owner_party_id)
        or exists (select 1 from property.ownership_shares sh join property.ownership_sets os on os.id = sh.ownership_set_id and os.tenant_id = sh.tenant_id
                   join property.leases l on l.property_id = os.property_id and l.tenant_id = os.tenant_id
                   where sh.owner_party_id = o.owner_party_id and l.created_at > o.signed_at))) as "referralDue"
    from property.owner_leads o order by case o.stage when 'inquiry' then 0 when 'consultation' then 1 when 'proposal' then 2 when 'signed' then 3 else 4 end, o.created_at desc`));
}

const ORDER: Record<LeadStage, number> = { inquiry: 0, consultation: 1, proposal: 2, signed: 3, lost: -1 };

const moveSchema = z.object({ stage: z.enum(LEAD_STAGES), lostReason: z.string().trim().max(500).optional(), rentEstimateMinor: z.number().int().min(0).max(100_000_00).nullish() });

/**
 * Move a lead along. It may skip ahead (a consultation and proposal on the same day) but not go back;
 * a lost lead can be reopened as a new inquiry. Signing creates the owner record.
 */
export function moveOwnerLead(db: Db, tenantId: string, actor: Actor, id: string, input: z.input<typeof moveSchema>) {
  return run(db, tenantId, async (tx) => {
    member(actor);
    const m = moveSchema.parse(input);
    const [o] = await rows<{ stage: LeadStage; name: string; email: string | null; phone: string | null; owner_party_id: string | null }>(tx, sql`
      select stage, name, email, phone, owner_party_id from property.owner_leads where id = ${z.uuid().parse(id)} for update`);
    if (!o) throw new OrgError('Lead not found.', 'not_found');
    if (o.stage === 'signed') throw new OrgError('This owner already signed.', 'conflict');
    if (m.stage === o.stage) return;
    if (m.stage === 'lost') {
      if (!m.lostReason || m.lostReason.length < 3) throw new OrgError('Say why the lead was lost; it helps the next proposal.', 'invalid');
      await tx.execute(sql`update property.owner_leads set stage = 'lost', lost_at = now(), lost_reason = ${m.lostReason}, updated_at = now() where id = ${id}`);
    } else if (o.stage === 'lost') {
      if (m.stage !== 'inquiry') throw new OrgError('Reopen a lost lead as a new inquiry first.', 'invalid');
      await tx.execute(sql`update property.owner_leads set stage = 'inquiry', lost_at = null, lost_reason = null, updated_at = now() where id = ${id}`);
    } else {
      if (ORDER[m.stage] < ORDER[o.stage]) throw new OrgError('A lead moves forward only.', 'invalid');
      let party = o.owner_party_id;
      if (m.stage === 'signed' && !party) {
        // The same email already on file stays one person.
        const [same] = o.email ? await rows<{ id: string }>(tx, sql`select id from public.customers where lower(email::text) = lower(${o.email}) order by created_at limit 1`) : [];
        const [first, ...rest] = o.name.split(/\s+/);
        party = same?.id ?? (await createCustomerTx(tx, tenantId, actor, customerSchema.parse({ firstName: first, lastName: rest.join(' ') || first, email: o.email ?? undefined, phone: o.phone ?? undefined, address: { country: 'US' } }))).id;
        await addPartyRoleTx(tx, tenantId, actor, party, 'owner');
      }
      await tx.execute(sql`update property.owner_leads set stage = ${m.stage}, updated_at = now(), owner_party_id = ${party},
        rent_estimate_minor = coalesce(${m.rentEstimateMinor ?? null}::bigint, rent_estimate_minor),
        consultation_at = case when ${ORDER[m.stage]} >= 1 then coalesce(consultation_at, now()) else consultation_at end,
        proposal_at = case when ${ORDER[m.stage]} >= 2 then coalesce(proposal_at, now()) else proposal_at end,
        signed_at = case when ${m.stage} = 'signed' then now() end where id = ${id}`);
    }
    await audit(tx, tenantId, actor, { type: 'owner_lead', id }, 'owner_lead.moved', { from: o.stage, to: m.stage });
  });
}

export function updateOwnerLeadNotes(db: Db, tenantId: string, actor: Actor, id: string, notes: string) {
  return run(db, tenantId, async (tx) => {
    member(actor);
    const n = z.string().trim().max(4000).parse(notes);
    const r = await tx.execute(sql`update property.owner_leads set notes = ${n || null}, updated_at = now() where id = ${z.uuid().parse(id)} returning id`);
    if (!r.length) throw new OrgError('Lead not found.', 'not_found');
  });
}

export function markReferralAsked(db: Db, tenantId: string, actor: Actor, id: string) {
  return run(db, tenantId, async (tx) => {
    member(actor);
    const r = await tx.execute(sql`update property.owner_leads set referral_asked_at = now(), updated_at = now() where id = ${z.uuid().parse(id)} and stage = 'signed' and referral_asked_at is null returning id`);
    if (!r.length) throw new OrgError('Nothing to mark.', 'invalid');
    await audit(tx, tenantId, actor, { type: 'owner_lead', id }, 'owner_lead.referral_asked');
  });
}
