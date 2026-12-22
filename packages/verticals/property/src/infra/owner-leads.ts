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
import { USE_REQUIRED } from '../domain/forms';
import { P } from '../domain/settings';
import { settingTx } from './config';
import { formsBlockTx } from './forms';
import { notifyApproversTx } from './notices';
import { attachInquiryFilesTx, type InquiryFiles } from './owner-uploads';
import { run, today } from './run';
import { createPropertyTx } from './setup';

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

/** The home the lead is about; each part is optional and falls back to the workspace's defaults when the agreement is signed. */
export const setupSchema = z.object({
  name: z.string().trim().max(120).optional(),
  code: z.string().trim().toUpperCase().max(20).optional(),
  city: z.string().trim().max(80).optional(),
  region: z.string().trim().toUpperCase().max(2).optional(),
  feeBp: z.number().int().min(0).max(10_000).nullish(),
  minimumMinor: z.number().int().min(0).nullish(),
  reserveMinor: z.number().int().min(0).nullish(),
  propertyId: z.uuid().nullish(),
  /** A commercial property: its owner is offered the commercial forms. */
  use: z.enum(['residential', 'commercial']).optional(),
});
export type LeadSetup = z.infer<typeof setupSchema>;
export const SETUP_DEFAULTS = { city: 'San Antonio', region: 'TX' };

const leadSchema = z.object({
  setup: setupSchema.optional(),
  beds: z.number().min(0).max(20, 'Bedrooms: 20 at most.').nullish(),
  baths: z.number().min(0).max(20, 'Bathrooms: 20 at most.').nullish(),
  sqft: z.number().int().min(100, 'Square feet: at least 100.').max(50_000, 'Square feet: 50,000 at most.').nullish(),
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
  /** The latest proposal link: waiting, opened, signed, declined; null when none was sent. */
  link: 'sent' | 'opened' | 'expired' | 'signed' | 'declined' | 'void' | null;
};

async function insertLeadTx(tx: Tx, tenantId: string, by: string, l: z.output<typeof leadSchema>) {
  const [row] = await rows<{ id: string }>(tx, sql`insert into property.owner_leads (tenant_id, name, email, phone, property_address, homes, source, referred_by, rent_estimate_minor, notes, created_by, property_setup, beds, baths, sqft)
    values (${tenantId}, ${l.name}, ${l.email ?? null}, ${l.phone || null}, ${l.propertyAddress || null}, ${l.homes}, ${l.source}, ${l.referredBy || null}, ${l.rentEstimateMinor ?? null}, ${l.notes || null}, ${by}, ${l.setup ? JSON.stringify(l.setup) : null}::jsonb,
    ${l.beds ?? null}, ${l.baths ?? null}, ${l.sqft ?? null}) returning id`);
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
export async function submitOwnerInquiry(db: Db, slug: string, input: z.input<typeof leadSchema>, files: InquiryFiles = {}) {
  if (!/^[a-z0-9-]{1,60}$/.test(slug)) return null;
  const [t] = await db.execute<{ id: string | null }>(sql`select app_tenant_id_by_slug(${slug}) as id`);
  const tenantId = t?.id;
  if (!tenantId) return null;
  const l = leadSchema.parse({ ...input, source: 'website' });
  return run(db, tenantId, async (tx) => {
    const [on] = await rows<{ on: boolean }>(tx, sql`select 'property' = any(verticals) as on from public.tenants where id = ${tenantId}`);
    if (!on?.on) return null;
    const id = await insertLeadTx(tx, tenantId, 'website', l);
    await attachInquiryFilesTx(tx, tenantId, id, files);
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
                   where sh.owner_party_id = o.owner_party_id and l.created_at > o.signed_at))) as "referralDue",
      (select case when a.status <> 'sent' then a.status when a.token_expires <= now() then 'expired' when a.first_viewed_at is not null then 'opened' else 'sent' end
        from property.owner_agreements a where a.lead_id = o.id order by a.created_at desc limit 1) as link
    from property.owner_leads o order by case o.stage when 'inquiry' then 0 when 'consultation' then 1 when 'proposal' then 2 when 'signed' then 3 else 4 end, o.created_at desc`));
}


const codeFrom = (text: string) => text.replace(/[^A-Za-z0-9 ]/g, ' ').trim().split(/\s+/).filter(Boolean).slice(0, 2).join('').toUpperCase().slice(0, 8) || 'HOME';

/**
 * Signing the agreement puts the home on the books: a property, its owner, the fee and the repair reserve,
 * from what the lead holds (the workspace defaults fill any gap). Skipped when the lead has no address.
 */
async function createLeadPropertyTx(tx: Tx, tenantId: string, actor: Actor, leadId: string, ownerPartyId: string): Promise<string | null> {
  const [l] = await rows<{ address: string | null; setup: LeadSetup | null }>(tx, sql`select property_address as address, property_setup as setup from property.owner_leads where id = ${leadId}`);
  if (!l?.address || l.setup?.propertyId) return l?.setup?.propertyId ?? null;
  const s = l.setup ?? {};
  const taken = new Set((await rows<{ code: string }>(tx, sql`select code from property.properties`)).map((r) => r.code));
  const base = s.code || codeFrom(s.name || l.address);
  let code = base, n = 2;
  while (taken.has(code)) code = `${base.slice(0, 17)}${n++}`;
  const { propertyId } = await createPropertyTx(tx, tenantId, actor, {
    code, name: s.name || l.address.slice(0, 120), line1: l.address, city: s.city || SETUP_DEFAULTS.city, region: s.region?.length === 2 ? s.region : SETUP_DEFAULTS.region,
    // Chosen before the papers go out (leadUseMissingTx); only a lead sent before that rule has none.
    owners: [{ partyId: ownerPartyId, shareBp: 10_000 }], use: s.use ?? 'residential',
    managementBp: s.feeBp ?? (await settingTx(tx, P.managementBp)), minimumMinor: s.minimumMinor ?? (await settingTx(tx, P.minimumFeeMinor)),
    reserveTargetMinor: s.reserveMinor ?? (await settingTx(tx, P.reserveMinor)), startsOn: await today(tx),
  });
  await tx.execute(sql`update property.owner_leads set property_setup = coalesce(property_setup, '{}'::jsonb) || ${JSON.stringify({ propertyId })}::jsonb where id = ${leadId}`);
  return propertyId;
}

/**
 * Residential or commercial is chosen before the owner's home is put on the books (never assumed): checked when
 * their papers are sent and when they are marked signed by hand. Null when it is chosen or no home will be made.
 */
export async function leadUseMissingTx(tx: Tx, leadId: string): Promise<string | null> {
  const [l] = await rows<{ address: string | null; use: string | null; pid: string | null }>(tx, sql`
    select property_address as address, property_setup->>'use' as use, property_setup->>'propertyId' as pid from property.owner_leads where id = ${leadId}`);
  if (!l?.address || l.use || l.pid) return null;
  return `${USE_REQUIRED.replace('the home', `${l.address}`)} Set it under Contact and property.`;
}

/** Mark an owner lead's property residential or commercial, on its own (the choice its papers wait for). */
export function setLeadUse(db: Db, tenantId: string, actor: Actor, leadId: string, use: 'residential' | 'commercial') {
  return run(db, tenantId, async (tx) => {
    member(actor);
    const u = z.enum(['residential', 'commercial']).parse(use);
    const r = await rows(tx, sql`update property.owner_leads set property_setup = coalesce(property_setup, '{}'::jsonb) || ${JSON.stringify({ use: u })}::jsonb, updated_at = now()
      where id = ${z.uuid().parse(leadId)} and stage <> 'signed' returning id`);
    if (!r.length) throw new OrgError('Lead not found, or the owner already signed (change it under Properties).', 'not_found');
    await audit(tx, tenantId, actor, { type: 'owner_lead', id: leadId }, 'owner_lead.use_set', { use: u });
  });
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
    if (input.stage === 'signed') {
      const missing = await leadUseMissingTx(tx, z.uuid().parse(id));
      if (missing) throw new OrgError(missing, 'invalid');
    }
    return moveOwnerLeadTx(tx, tenantId, actor, id, input);
  });
}

/** The same inside an open transaction: a team member by hand, or the owner through their signing link. */
/** `formsChecked`: the caller already made sure the forms required for signing up an owner are done. */
export async function moveOwnerLeadTx(tx: Tx, tenantId: string, actor: Actor, id: string, input: z.input<typeof moveSchema>, opts: { formsChecked?: boolean } = {}) {
  {
    const m = moveSchema.parse(input);
    const [o] = await rows<{ stage: LeadStage; name: string; email: string | null; phone: string | null; owner_party_id: string | null }>(tx, sql`
      select stage, name, email, phone, owner_party_id from property.owner_leads where id = ${z.uuid().parse(id)} for update`);
    if (!o) throw new OrgError('Lead not found.', 'not_found');
    if (o.stage === 'signed') throw new OrgError('This owner already signed.', 'conflict');
    if (m.stage === o.stage) return;
    // The forms required for signing up an owner (Forms page) are signed first, here or elsewhere (QA QM-F-01).
    if (m.stage === 'signed' && !opts.formsChecked) {
      const block = await formsBlockTx(tx, { type: 'owner_lead', id });
      if (block) throw new OrgError(`${block} Send them to sign, or upload the copies signed elsewhere, before marking the owner signed.`, 'invalid');
    }
    // Decided by hand: a signing link still open must not be able to decide it again.
    if (m.stage === 'signed' || m.stage === 'lost') await tx.execute(sql`update property.owner_agreements set status = 'void' where lead_id = ${id} and status = 'sent'`);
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
      if (m.stage === 'signed') await createLeadPropertyTx(tx, tenantId, actor, id, party!);
      await tx.execute(sql`update property.owner_leads set stage = ${m.stage}, updated_at = now(), owner_party_id = ${party},
        rent_estimate_minor = coalesce(${m.rentEstimateMinor ?? null}::bigint, rent_estimate_minor),
        consultation_at = case when ${ORDER[m.stage]} >= 1 then coalesce(consultation_at, now()) else consultation_at end,
        proposal_at = case when ${ORDER[m.stage]} >= 2 then coalesce(proposal_at, now()) else proposal_at end,
        signed_at = case when ${m.stage} = 'signed' then now() end where id = ${id}`);
    }
    await audit(tx, tenantId, actor, { type: 'owner_lead', id }, 'owner_lead.moved', { from: o.stage, to: m.stage });
  }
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
