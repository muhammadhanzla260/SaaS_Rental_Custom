/**
 * Owner onboarding (M&G plan page 2, steps 1-8): comparable rentals and a rent recommendation, the
 * make-ready estimate, a proposal with the written fee schedule, the IABS notice, ownership and signing
 * authority, the signed agreement, the funded reserve, the inspection, any existing tenant, and finally
 * "approved for marketing" by a second person. The same checklist engine runs turnovers ("approved to re-list").
 */
import { sql } from 'drizzle-orm';
import { z } from 'zod';
import type { Db, Tx } from '../db';
import { type Actor, audit, getFile, OrgError, readFileBytes, storeFile } from '@rental/platform';
import { money, toMajorString } from '@rental/kernel';
import { P } from '../domain/settings';
import { setupSchema, type LeadSetup } from './owner-leads';
import { listAfterApprovalTx } from './auto-listing';
import { settingTx } from './config';
import { dateText, usdText } from './notices';
import { renderPdf, type PdfBlock } from './pdf';
import { run, today } from './run';

const rows = async <T>(tx: Tx, q: ReturnType<typeof sql>) => Array.from(await tx.execute(q)) as T[];
const member = (actor: Actor) => {
  if (actor.type !== 'user' || !actor.userId) throw new OrgError('A team member must do this.', 'forbidden');
  return actor.userId;
};
/** Basis points as a percentage (800 -> "8%", 850 -> "8.5%"); basis points share the cent's exponent. */
const pctText = (bp: number) => `${toMajorString(money(bp, 'USD')).replace(/\.?0+$/, '')}%`;

// ---------------------------------------------------------------- comps, recommendation, make-ready

const leadDetailsSchema = z.object({
  beds: z.number().min(0).max(20).nullish(),
  baths: z.number().min(0).max(20).nullish(),
  sqft: z.number().int().min(100).max(50_000).nullish(),
  makeReadyMinor: z.number().int().min(0).max(1_000_000_00).nullish(),
  makeReadyDays: z.number().int().min(0).max(365).nullish(),
  makeReadyNote: z.string().trim().max(2000).optional(),
});

export function saveLeadDetails(db: Db, tenantId: string, actor: Actor, leadId: string, input: z.input<typeof leadDetailsSchema>) {
  const d = leadDetailsSchema.parse(input);
  return run(db, tenantId, async (tx) => {
    member(actor);
    const r = await tx.execute(sql`update property.owner_leads set beds = ${d.beds ?? null}, baths = ${d.baths ?? null}, sqft = ${d.sqft ?? null},
      make_ready_minor = ${d.makeReadyMinor ?? null}, make_ready_days = ${d.makeReadyDays ?? null}, make_ready_note = ${d.makeReadyNote || null}, updated_at = now()
      where id = ${z.uuid().parse(leadId)} returning id`);
    if (!r.length) throw new OrgError('Lead not found.', 'not_found');
    await audit(tx, tenantId, actor, { type: 'owner_lead', id: leadId }, 'owner_lead.details');
  });
}

const leadContactSchema = z.object({
  name: z.string().trim().min(1, 'Enter the name.').max(200),
  email: z.union([z.literal(''), z.email('Enter a valid email address.')]).optional(),
  phone: z.union([z.literal(''), z.string().trim().regex(/^\+?[0-9 ()-]{7,25}$/, 'Enter a valid phone number, digits only, with the country code if it is not a US number (for example +92 309 1234567).')]).optional(),
  propertyAddress: z.string().trim().max(300).optional(),
  setup: setupSchema.omit({ propertyId: true }).optional(),
});

/** Fix a lead's contact details (a wrong phone number otherwise blocks signing). */
export function saveLeadContact(db: Db, tenantId: string, actor: Actor, leadId: string, input: z.input<typeof leadContactSchema>) {
  const d = leadContactSchema.parse(input);
  return run(db, tenantId, async (tx) => {
    member(actor);
    const r = await tx.execute(sql`update property.owner_leads set name = ${d.name}, email = ${d.email || null}, phone = ${d.phone || null},
      property_address = ${d.propertyAddress || null}, updated_at = now(),
      property_setup = coalesce(property_setup, '{}'::jsonb) || ${JSON.stringify(d.setup ?? {})}::jsonb where id = ${z.uuid().parse(leadId)} returning id`);
    if (!r.length) throw new OrgError('Lead not found.', 'not_found');
    await audit(tx, tenantId, actor, { type: 'owner_lead', id: leadId }, 'owner_lead.contact');
  });
}

const compSchema = z.object({
  address: z.string().trim().min(3, 'Enter the address of the comparable home.').max(300),
  beds: z.number().min(0).max(20).nullish(),
  baths: z.number().min(0).max(20).nullish(),
  sqft: z.number().int().min(100).max(50_000).nullish(),
  rentMinor: z.number().int().positive('Enter the rent.'),
  status: z.enum(['leased', 'listed']).default('leased'),
  source: z.string().trim().max(120).optional(),
  seenOn: z.iso.date().refine((d) => d <= new Date(Date.now() + 86_400_000).toISOString().slice(0, 10), 'The date seen cannot be in the future.').optional(),
});

export function addRentComp(db: Db, tenantId: string, actor: Actor, leadId: string, input: z.input<typeof compSchema>) {
  const c = compSchema.parse(input);
  return run(db, tenantId, async (tx) => {
    const by = member(actor);
    const [lead] = await rows<{ id: string }>(tx, sql`select id from property.owner_leads where id = ${z.uuid().parse(leadId)}`);
    if (!lead) throw new OrgError('Lead not found.', 'not_found');
    const [r] = await rows<{ id: string }>(tx, sql`insert into property.rent_comps (tenant_id, lead_id, address, beds, baths, sqft, rent_minor, status, source, seen_on, created_by)
      values (${tenantId}, ${leadId}, ${c.address}, ${c.beds ?? null}, ${c.baths ?? null}, ${c.sqft ?? null}, ${c.rentMinor}, ${c.status}, ${c.source || null}, ${c.seenOn ?? (await today(tx))}, ${by}) returning id`);
    await refreshRecommendationTx(tx, leadId);
    return r!.id;
  });
}

export function removeRentComp(db: Db, tenantId: string, actor: Actor, compId: string) {
  return run(db, tenantId, async (tx) => {
    member(actor);
    const [r] = await rows<{ lead_id: string }>(tx, sql`delete from property.rent_comps where id = ${z.uuid().parse(compId)} returning lead_id`);
    if (!r) throw new OrgError('Not found.', 'not_found');
    await refreshRecommendationTx(tx, r.lead_id);
  });
}

export type RentComp = { id: string; address: string; beds: string | null; baths: string | null; sqft: number | null; rent: string; status: string; source: string | null; seenOn: string };
export type Recommendation = { rentMinor: number; lowMinor: number; highMinor: number; basis: string; comps: number } | null;

const median = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
};

/**
 * The recommendation: with the home's size and at least two sized comps, the median rent per square
 * foot times the size; otherwise the median rent. Leased comps count; listed ones only when there are
 * fewer than three leased (asking rents run high). Rounded to the nearest $25.
 */
export function recommendRent(comps: { rent: number; sqft: number | null; status: string }[], sqft: number | null): Recommendation {
  const leased = comps.filter((c) => c.status === 'leased');
  const use = leased.length >= 3 ? leased : comps;
  if (!use.length) return null;
  const round = (v: number) => Math.round(v / 2500) * 2500;
  const sized = use.filter((c) => c.sqft);
  if (sqft && sized.length >= 2) {
    const perFt = sized.map((c) => c.rent / c.sqft!);
    return { rentMinor: round(median(perFt) * sqft), lowMinor: round(Math.min(...perFt) * sqft), highMinor: round(Math.max(...perFt) * sqft), basis: `median rent per sq ft of ${sized.length} comparable home${sized.length === 1 ? '' : 's'}`, comps: use.length };
  }
  const rents = use.map((c) => c.rent);
  return { rentMinor: round(median(rents)), lowMinor: Math.min(...rents), highMinor: Math.max(...rents), basis: `median rent of ${use.length} comparable home${use.length === 1 ? '' : 's'}`, comps: use.length };
}

async function compsTx(tx: Tx, leadId: string) {
  return rows<RentComp>(tx, sql`select id, address, beds::text, baths::text, sqft, rent_minor::text as rent, status, source, seen_on::text as "seenOn"
    from property.rent_comps where lead_id = ${leadId} order by seen_on desc, created_at desc`);
}

async function refreshRecommendationTx(tx: Tx, leadId: string) {
  const [l] = await rows<{ sqft: number | null }>(tx, sql`select sqft from property.owner_leads where id = ${leadId}`);
  const rec = recommendRent((await compsTx(tx, leadId)).map((c) => ({ rent: Number(c.rent), sqft: c.sqft, status: c.status })), l?.sqft ?? null);
  await tx.execute(sql`update property.owner_leads set recommended_rent_minor = ${rec?.rentMinor || null}, updated_at = now() where id = ${leadId}`);
  return rec;
}

export type LeadFile = {
  id: string; name: string; email: string | null; phone: string | null; propertyAddress: string | null; stage: string; beds: string | null; baths: string | null; sqft: number | null;
  rentEstimate: string | null; recommendedRent: string | null; makeReady: string | null; makeReadyDays: number | null; makeReadyNote: string | null;
  proposal: Proposal | null; proposalFileId: string | null; iabsGivenAt: string | null; ownerPartyId: string | null; notes: string | null; setup: LeadSetup | null;
  comps: RentComp[]; recommendation: Recommendation;
};

export function leadFile(db: Db, tenantId: string, leadId: string): Promise<LeadFile | null> {
  return run(db, tenantId, async (tx) => {
    const [l] = await rows<Omit<LeadFile, 'comps' | 'recommendation'>>(tx, sql`select id, name, email, phone, property_address as "propertyAddress", stage, beds::text, baths::text, sqft,
      rent_estimate_minor::text as "rentEstimate", recommended_rent_minor::text as "recommendedRent", make_ready_minor::text as "makeReady", make_ready_days as "makeReadyDays",
      make_ready_note as "makeReadyNote", proposal, proposal_file_id as "proposalFileId", to_char(iabs_given_at, 'YYYY-MM-DD') as "iabsGivenAt", owner_party_id as "ownerPartyId", notes, property_setup as setup
      from property.owner_leads where id = ${z.uuid().parse(leadId)}`);
    if (!l) return null;
    const comps = await compsTx(tx, leadId);
    return { ...l, comps, recommendation: recommendRent(comps.map((c) => ({ rent: Number(c.rent), sqft: c.sqft, status: c.status })), l.sqft) };
  });
}

// ---------------------------------------------------------------- proposal and fee schedule

export type Proposal = {
  date: string; rentMinor: number | null; lowMinor: number | null; highMinor: number | null; makeReadyMinor: number | null; makeReadyDays: number | null;
  fees: [string, string][]; sentVia: string | null; sentOn: string | null;
};

const SENT_VIA = ['email', 'in_person', 'mail'] as const;

/** The fee schedule as it stands today, in words an owner reads; terms agreed for this home replace the defaults. */
async function feeScheduleTx(tx: Tx, home: LeadSetup | null = null): Promise<[string, string][]> {
  const s = async <T>(d: Parameters<typeof settingTx<T>>[1]) => settingTx(tx, d);
  const mode = String(await s(P.placementFeeMode));
  const placement = mode === 'flat' ? usdText(await s(P.placementFeeMinor)) : `${pctText(await s(P.placementFeeBp))} of the first month's rent`;
  const markup = await s(P.maintenanceMarkupBp);
  const minimum = home?.minimumMinor ?? (await s(P.minimumFeeMinor));
  const out: [string, string][] = [
    ['Management fee', `${pctText(home?.feeBp ?? (await s(P.managementBp)))} of rent collected`],
    ['Minimum monthly fee', minimum ? `${usdText(minimum)} in months with rent collected` : 'None'],
    ['Leasing (placement) fee', placement],
    ['Renewal fee', (await s(P.renewalFeeMinor)) ? usdText(await s(P.renewalFeeMinor)) : 'None'],
    ['Maintenance coordination', markup ? `${pctText(markup)} added to vendor bills` : 'No markup on vendor bills'],
    ['Repair reserve kept in trust', [usdText(home?.reserveMinor ?? (await s(P.reserveMinor))), await s(P.reserveRefundNote)].filter(Boolean).join('. ')],
    ['Owner approval needed for repairs above', usdText(await s(P.ownerApprovalMinor))],
    ['Late fees', Number(await s(P.lateFeeCompanyBp)) ? `The company keeps ${pctText(await s(P.lateFeeCompanyBp))} of late fees collected` : 'All late fees collected go to the owner'],
    ['Owner payouts', `Monthly, after the trust account is reconciled (around day ${await s(P.payoutDay)})`],
  ];
  return out;
}

const proposalSchema = z.object({ sentVia: z.enum(SENT_VIA).nullish(), rentMinor: z.number().int().positive().nullish() });

/** Build the proposal PDF from the comps, make-ready estimate and today's fee schedule; record how it was sent. */
export function issueProposal(db: Db, tenantId: string, actor: Actor, leadId: string, input: z.input<typeof proposalSchema> = {}) {
  return run(db, tenantId, async (tx) => (await issueProposalTx(tx, tenantId, actor, leadId, input)).fileId);
}

/** With `agreement`, the document also carries the management agreement terms, ready to sign. */
export async function issueProposalTx(tx: Tx, tenantId: string, actor: Actor, leadId: string, input: z.input<typeof proposalSchema>, agreement?: string) {
  const p = proposalSchema.parse(input);
  {
    const by = member(actor);
    const [l] = await rows<{ name: string; address: string | null; stage: string; sqft: number | null; make_ready: string | null; days: number | null; note: string | null; setup: LeadSetup | null }>(tx, sql`
      select name, property_address as address, stage, sqft, make_ready_minor::text as make_ready, make_ready_days as days, make_ready_note as note, property_setup as setup
      from property.owner_leads where id = ${z.uuid().parse(leadId)} for update`);
    if (!l) throw new OrgError('Lead not found.', 'not_found');
    if (l.stage === 'lost') throw new OrgError('Reopen the lead first.', 'invalid');
    const comps = await compsTx(tx, leadId);
    const rec = recommendRent(comps.map((c) => ({ rent: Number(c.rent), sqft: c.sqft, status: c.status })), l.sqft);
    const day = await today(tx);
    const rent = p.rentMinor ?? rec?.rentMinor ?? null;
    const proposal: Proposal = {
      date: day, rentMinor: rent, lowMinor: rec?.lowMinor ?? null, highMinor: rec?.highMinor ?? null, makeReadyMinor: l.make_ready === null ? null : Number(l.make_ready),
      makeReadyDays: l.days, fees: await feeScheduleTx(tx, l.setup), sentVia: p.sentVia ?? null, sentOn: p.sentVia ? day : null,
    };
    const [biz] = await rows<{ name: string; phone: string | null; email: string | null }>(tx, sql`select name, phone, email::text as email from public.tenants where id = ${tenantId}`);
    const blocks: PdfBlock[] = [
      { kind: 'heading', text: 'Recommended rent' },
      { kind: 'pairs', pairs: [
        ['Recommended monthly rent', rent ? usdText(rent) : 'To be set after we review comparable homes'],
        ...(rec ? [['Range from comparable homes', `${usdText(rec.lowMinor)} to ${usdText(rec.highMinor)}`] as [string, string], ['How we got there', rec.basis] as [string, string]] : []),
      ] },
    ];
    if (comps.length) {
      blocks.push({ kind: 'table', columns: [{ label: 'Comparable home', width: 230 }, { label: 'Beds/Baths', width: 70 }, { label: 'Sq ft', width: 55, align: 'right' }, { label: 'Rent', width: 70, align: 'right' }, { label: 'Status', width: 60 }],
        rows: comps.map((c) => [c.address, `${c.beds ?? '-'}/${c.baths ?? '-'}`, c.sqft ? String(c.sqft) : '-', usdText(c.rent), c.status === 'leased' ? 'Leased' : 'Listed']) });
    }
    blocks.push(
      { kind: 'heading', text: 'Getting the home ready' },
      { kind: 'pairs', pairs: [
        ['Estimated make-ready cost', proposal.makeReadyMinor === null ? 'After our inspection' : usdText(proposal.makeReadyMinor)],
        ['Estimated time to rent-ready', proposal.makeReadyDays === null ? 'After our inspection' : `${proposal.makeReadyDays} days`],
      ] },
      ...(l.note ? [{ kind: 'text', lines: [l.note] } as PdfBlock] : []),
      { kind: 'heading', text: 'Fee schedule' },
      { kind: 'pairs', pairs: proposal.fees },
      { kind: 'text', lines: [`${agreement ? 'These fees are part of the management agreement below.' : 'Fees and terms are confirmed in the written management agreement.'} Rent figures are estimates, not a guarantee.`, 'Client funds are held in a separate trust account and reconciled every month before owners are paid.'], size: 9 },
      ...(agreement ? [{ kind: 'heading', text: 'Management agreement' }, { kind: 'text', lines: agreement.split(/\n+/).map((x) => x.trim()).filter(Boolean) }] as PdfBlock[] : []),
    );
    const bytes = renderPdf({ title: agreement ? 'Management proposal and agreement' : 'Property management proposal', subtitle: [`For ${l.name}${l.address ? ` · ${l.address}` : ''}`, `${biz?.name ?? ''} · ${dateText(day)}`, [biz?.phone, biz?.email].filter(Boolean).join(' · ')], blocks, footer: `${biz?.name ?? ''} · Proposal` });
    const fileId = await storeFile(tx, tenantId, by, { filename: `proposal-${l.name.normalize('NFD').replace(/[^a-z0-9]+/gi, '-').toLowerCase()}-${day}.pdf`, mime: 'application/pdf', bytes }, 'owner_proposal', false);
    await tx.execute(sql`update property.owner_leads set proposal = ${JSON.stringify(proposal)}::text::jsonb, proposal_file_id = ${fileId}, updated_at = now(),
      rent_estimate_minor = coalesce(${rent}::bigint, rent_estimate_minor),
      stage = case when ${!!p.sentVia} and stage in ('inquiry','consultation') then 'proposal' else stage end,
      consultation_at = case when ${!!p.sentVia} then coalesce(consultation_at, now()) else consultation_at end,
      proposal_at = case when ${!!p.sentVia} then coalesce(proposal_at, now()) else proposal_at end
      where id = ${leadId}`);
    await audit(tx, tenantId, actor, { type: 'owner_lead', id: leadId }, 'owner_lead.proposal', { sentVia: p.sentVia ?? null, rentMinor: rent });
    return { fileId, bytes, proposal };
  }
}

/** The stored proposal PDF, for download by the office. */
export function proposalFileId(db: Db, tenantId: string, leadId: string) {
  return run(db, tenantId, async (tx) => (await rows<{ f: string | null }>(tx, sql`select proposal_file_id as f from property.owner_leads where id = ${z.uuid().parse(leadId)}`))[0]?.f ?? null);
}

/** The proposal PDF's bytes for the download route. */
export async function proposalFile(db: Db, tenantId: string, leadId: string) {
  const id = await proposalFileId(db, tenantId, leadId);
  const f = id ? await getFile(db, tenantId, id) : null;
  const bytes = f ? await readFileBytes(f) : null;
  return f && bytes ? { filename: f.filename, mime: f.mime, bytes } : null;
}

// ---------------------------------------------------------------- checklists

export type ChecklistKind = 'owner_onboarding' | 'turnover';
type AutoKey = 'lead_comps' | 'lead_proposal' | 'lead_iabs' | 'agreement' | 'reserve' | 'inspection_onboarding' | 'inspection_move_out' | 'keys_back' | 'repairs_closed';
export type CheckItem = {
  key: string; label: string; hint?: string; auto?: AutoKey; needsDoc?: boolean; allowNa?: boolean;
  done: boolean; na?: boolean; by?: string | null; at?: string | null; note?: string | null; documentId?: string | null;
};
type Template = Omit<CheckItem, 'done'>;
/** Items that tick themselves from the owner lead but may still be ticked by hand. */
const FROM_LEAD = ['consultation', 'make_ready'];

export const CHECKLIST_TEMPLATES: Record<ChecklistKind, Template[]> = {
  owner_onboarding: [
    { key: 'consultation', label: 'Consultation held; owner goals, occupancy and known repairs recorded' },
    { key: 'comps', label: 'Comparable rentals reviewed and a rent recommended', auto: 'lead_comps', allowNa: true },
    { key: 'make_ready', label: 'Make-ready cost and timing estimated', hint: 'Put the estimate on the owner lead.' },
    { key: 'proposal', label: 'Proposal and written fee schedule delivered', auto: 'lead_proposal', allowNa: true },
    { key: 'iabs', label: 'Information About Brokerage Services given to the owner', auto: 'lead_iabs', allowNa: true },
    { key: 'authority', label: 'Ownership and signing authority verified', hint: 'Deed or county record, plus entity papers, trust certificate or power of attorney if someone signs for the owner. Attach it.', needsDoc: true },
    { key: 'agreement', label: 'Management agreement signed', auto: 'agreement' },
    { key: 'insurance', label: "Owner's landlord insurance on file", hint: 'Attach the declarations page.', needsDoc: true, allowNa: true },
    { key: 'reserve', label: 'Repair reserve funded in trust', auto: 'reserve' },
    { key: 'inspection', label: 'Property inspected; condition, photos and safety items recorded', auto: 'inspection_onboarding' },
    { key: 'existing_tenant', label: 'Existing tenant transferred: lease, deposit and ledger received from the last manager', allowNa: true, hint: 'Mark "Not needed" for a vacant home.' },
    { key: 'utilities', label: 'Utilities, HOA and access (keys, codes, garage remotes) recorded' },
  ],
  turnover: [
    { key: 'keys_back', label: 'Keys and remotes returned; possession confirmed', auto: 'keys_back' },
    { key: 'move_out_inspection', label: 'Move-out inspection finished and compared with move-in', auto: 'inspection_move_out' },
    { key: 'rekey', label: 'Locks rekeyed (Texas: within 7 days of the tenant leaving)' },
    { key: 'smoke', label: 'Smoke alarms tested; security devices checked' },
    { key: 'repairs', label: 'Make-ready repairs finished', auto: 'repairs_closed' },
    { key: 'clean', label: 'Cleaned, and photographed for the listing' },
    { key: 'utilities', label: 'Utilities back in the owner\'s name' },
  ],
};

type Row = { id: string; kind: ChecklistKind; subject_type: 'property' | 'unit'; subject_id: string; title: string; items: CheckItem[]; status: 'open' | 'approved';
  approved_by: string | null; approved_at: string | null; created_by: string; created_at: string; property_id: string };

export async function createChecklistTx(tx: Tx, tenantId: string, by: string, c: { kind: ChecklistKind; subjectType: 'property' | 'unit'; subjectId: string; title: string }) {
  const [open] = await rows<{ id: string }>(tx, sql`select id from property.checklists where kind = ${c.kind} and subject_id = ${c.subjectId} and status = 'open'`);
  if (open) return open.id;
  const items: CheckItem[] = CHECKLIST_TEMPLATES[c.kind].map((t) => ({ ...t, done: false }));
  const [r] = await rows<{ id: string }>(tx, sql`insert into property.checklists (tenant_id, kind, subject_type, subject_id, title, items, created_by)
    values (${tenantId}, ${c.kind}, ${c.subjectType}, ${c.subjectId}, ${c.title.slice(0, 200)}, ${JSON.stringify(items)}::text::jsonb, ${by}) returning id`);
  return r!.id;
}

/** Start onboarding for a property (one open checklist at a time). */
export function startOwnerOnboarding(db: Db, tenantId: string, actor: Actor, propertyId: string) {
  return run(db, tenantId, async (tx) => {
    const by = member(actor);
    const [p] = await rows<{ name: string }>(tx, sql`select name from property.properties where id = ${z.uuid().parse(propertyId)}`);
    if (!p) throw new OrgError('Property not found.', 'not_found');
    const [done] = await rows<{ id: string }>(tx, sql`select id from property.checklists where kind = 'owner_onboarding' and subject_id = ${propertyId} and status = 'approved' limit 1`);
    if (done) throw new OrgError('This property is already approved for marketing.', 'conflict');
    const id = await createChecklistTx(tx, tenantId, by, { kind: 'owner_onboarding', subjectType: 'property', subjectId: propertyId, title: `Onboarding: ${p.name}` });
    await audit(tx, tenantId, actor, { type: 'checklist', id }, 'checklist.started', { kind: 'owner_onboarding' });
    return id;
  });
}

type Lead = { id: string; recommended: string | null; proposal_at: string | null; iabs: string | null; met_at: string | null; make_ready: string | null; ready_days: number | null };
/** What the automatic items read, gathered for many checklists in a fixed number of queries (QA AC-G-01). */
type Facts = {
  lead?: Lead; agreementBp?: number; reserveTarget: number; reserveHeld: number; onboardingInspection?: string;
  disposition?: { lease_id: string; keys: number | null; possession: string | null }; moveOutInspection?: string; openJobs: number;
};

async function factsTx(tx: Tx, cs: Row[]): Promise<Map<string, Facts>> {
  const out = new Map<string, Facts>(cs.map((c) => [c.id, { reserveTarget: 0, reserveHeld: 0, openJobs: 0 }]));
  if (!cs.length) return out;
  const props = [...new Set(cs.map((c) => c.property_id).filter(Boolean))];
  const open = cs.filter((c) => c.status === 'open');
  const openProps = [...new Set(open.map((c) => c.property_id).filter(Boolean))];
  const units = [...new Set(open.filter((c) => c.subject_type === 'unit').map((c) => c.subject_id))];
  const arr = (a: string[]) => sql`string_to_array(${a.join(',') || ''}, ',')::uuid[]`;
  const leads = props.length ? await rows<Lead & { property_id: string }>(tx, sql`
    select distinct on (os.property_id) os.property_id, o.id, o.recommended_rent_minor::text as recommended, o.proposal_at::text, o.iabs_given_at::text as iabs,
      o.consultation_at::text as met_at, o.make_ready_minor::text as make_ready, o.make_ready_days as ready_days
    from property.ownership_sets os join property.ownership_shares s on s.ownership_set_id = os.id and s.tenant_id = os.tenant_id
    join property.owner_leads o on o.owner_party_id = s.owner_party_id and o.tenant_id = s.tenant_id
    where os.property_id = any(${arr(props)}) and os.effective @> current_date
    order by os.property_id, o.signed_at desc nulls last, o.created_at desc`) : [];
  const agreements = openProps.length ? await rows<{ property_id: string; bp: number; target: string }>(tx, sql`
    select distinct on (property_id) property_id, management_bp as bp, coalesce(reserve_target_minor, 0)::text as target from property.management_agreements
    where property_id = any(${arr(openProps)}) and status = 'active' and term @> current_date order by property_id`) : [];
  const held = openProps.length ? await rows<{ property_id: string; held: string }>(tx, sql`
    select j.subject_id as property_id, sum(j.credit_minor - j.debit_minor)::text as held from platform.journal_lines j
    join platform.ledger_accounts a on a.tenant_id = j.tenant_id and a.id = j.account_id and a.code = '2000'
    where j.subject_type = 'property' and j.subject_id = any(${arr(openProps)}) group by j.subject_id`) : [];
  const inspections = openProps.length ? await rows<{ property_id: string; on: string }>(tx, sql`
    select distinct on (property_id) property_id, inspected_on::text as on from property.inspections
    where property_id = any(${arr(openProps)}) and kind = 'onboarding' and status = 'final' order by property_id, inspected_on desc`) : [];
  const dispositions = units.length ? await rows<{ unit_id: string; lease_id: string; keys: number | null; possession: string | null; mo: string | null }>(tx, sql`
    select distinct on (l.unit_id) l.unit_id, d.lease_id, d.keys_returned as keys, d.possession_confirmed_at::text as possession,
      (select i.inspected_on::text from property.inspections i where i.lease_id = d.lease_id and i.kind = 'move_out' and i.status = 'final' limit 1) as mo
    from property.deposit_dispositions d join property.leases l on l.id = d.lease_id and l.tenant_id = d.tenant_id
    where l.unit_id = any(${arr(units)}) order by l.unit_id, d.surrendered_on desc`) : [];
  const turnovers = open.filter((c) => c.kind === 'turnover');
  const jobs = turnovers.length ? await rows<{ id: string; n: number }>(tx, sql`
    select c.id, (select count(*)::int from property.work_orders w where w.property_id = c.property_id and w.status not in ('completed','cancelled') and w.created_at >= c.created_at) as n
    from (select unnest(${arr(turnovers.map((c) => c.id))}) as id, unnest(${arr(turnovers.map((c) => c.property_id))}) as property_id,
                 unnest(string_to_array(${turnovers.map((c) => c.created_at).join('|')}, '|')::timestamptz[]) as created_at) c`) : [];
  const by = <T extends Record<string, unknown>>(list: T[], k: keyof T) => new Map(list.map((r) => [r[k] as string, r]));
  const L = by(leads, 'property_id'), A = by(agreements, 'property_id'), H = by(held, 'property_id'), I = by(inspections, 'property_id'), D = by(dispositions, 'unit_id'), J = by(jobs, 'id');
  for (const c of cs) {
    const f = out.get(c.id)!;
    f.lead = L.get(c.property_id);
    const a = A.get(c.property_id);
    if (a) { f.agreementBp = a.bp; f.reserveTarget = Number(a.target); }
    f.reserveHeld = Number(H.get(c.property_id)?.held ?? 0);
    f.onboardingInspection = I.get(c.property_id)?.on;
    const d = c.subject_type === 'unit' ? D.get(c.subject_id) : undefined;
    if (d) { f.disposition = { lease_id: d.lease_id, keys: d.keys, possession: d.possession }; f.moveOutInspection = d.mo ?? undefined; }
    f.openJobs = J.get(c.id)?.n ?? 0;
  }
  return out;
}

/** Live state of the automatic items, worded for the person reading the checklist. */
function autoState(f: Facts, key: AutoKey): { done: boolean; detail: string } {
  switch (key) {
    case 'lead_comps': case 'lead_proposal': case 'lead_iabs': {
      const l = f.lead;
      if (!l) return { done: false, detail: 'No signed owner lead for this property: record it on the lead, or mark not needed with a reason.' };
      if (key === 'lead_comps') return l.recommended ? { done: true, detail: `Recommended ${usdText(l.recommended)}` } : { done: false, detail: 'Add comparable homes on the owner lead.' };
      if (key === 'lead_proposal') return l.proposal_at ? { done: true, detail: `Sent ${l.proposal_at.slice(0, 10)}` } : { done: false, detail: 'Issue and send the proposal from the owner lead.' };
      return l.iabs ? { done: true, detail: `Given ${l.iabs.slice(0, 10)}` } : { done: false, detail: 'Record the IABS notice on the owner lead.' };
    }
    case 'agreement':
      return f.agreementBp !== undefined ? { done: true, detail: `Active, ${pctText(f.agreementBp)} fee` } : { done: false, detail: 'Add the management agreement on the property.' };
    case 'reserve': {
      const target = f.reserveTarget, held = f.reserveHeld;
      if (!target) return { done: true, detail: 'No reserve required by the agreement' };
      return held >= target ? { done: true, detail: `${usdText(held)} held, target ${usdText(target)}` } : { done: false, detail: `${usdText(held)} held of ${usdText(target)}: ask the owner for a contribution (Bills, Money asked of owners).` };
    }
    case 'inspection_onboarding':
      return f.onboardingInspection ? { done: true, detail: `Finished ${f.onboardingInspection}` } : { done: false, detail: 'Do the onboarding inspection and mark it final.' };
    case 'keys_back':
      return f.disposition?.possession ? { done: true, detail: `${f.disposition.keys ?? 0} key(s) back; possession confirmed` } : { done: false, detail: 'Record the keys and possession on Move-out.' };
    case 'inspection_move_out':
      return f.moveOutInspection ? { done: true, detail: `Finished ${f.moveOutInspection}` } : { done: false, detail: 'Do the move-out inspection and mark it final.' };
    case 'repairs_closed':
      return f.openJobs ? { done: false, detail: `${f.openJobs} repair job(s) still open` } : { done: true, detail: 'No open repair jobs since the turnover started' };
  }
}

export type ChecklistView = Omit<Row, 'items'> & { items: (CheckItem & { detail?: string })[]; ready: boolean; subject: string; leadId: string | null };

/** Checklists with their property and subject name in one query. */
const base = sql`select c.id, c.kind, c.subject_type, c.subject_id, c.title, c.items, c.status, c.approved_by, c.approved_at::text, c.created_by, c.created_at::text,
    coalesce(p.id, up.id) as property_id, coalesce(p.name, up.name || ' · ' || u.label, '') as subject
  from property.checklists c
  left join property.properties p on c.subject_type = 'property' and p.id = c.subject_id and p.tenant_id = c.tenant_id
  left join property.units u on c.subject_type = 'unit' and u.id = c.subject_id and u.tenant_id = c.tenant_id
  left join property.properties up on up.id = u.property_id and up.tenant_id = u.tenant_id`;

async function loadTx(tx: Tx, id: string, lock = false) {
  const [c] = await rows<Row & { subject: string }>(tx, sql`${base} where c.id = ${z.uuid().parse(id)} ${lock ? sql`for update of c` : sql``}`);
  if (!c) throw new OrgError('Checklist not found.', 'not_found');
  return c;
}

function view(c: Row & { subject: string }, f: Facts): ChecklistView {
  const items = c.items.map((i) => {
    if (c.kind === 'owner_onboarding' && c.status === 'open' && !i.done && !i.na && FROM_LEAD.includes(i.key)) {
      if (i.key === 'consultation' && f.lead?.met_at) return { ...i, done: true, at: f.lead.met_at, detail: `On the owner lead, ${f.lead.met_at.slice(0, 10)}` };
      if (i.key === 'make_ready' && f.lead?.make_ready) return { ...i, done: true, detail: `${usdText(f.lead.make_ready)}${f.lead.ready_days === null ? '' : ` over ${f.lead.ready_days} days`}, from the owner lead` };
      return i;
    }
    if (!(i.auto && !i.na && c.status === 'open')) return i;
    const s = autoState(f, i.auto);
    return { ...i, done: s.done, detail: s.detail };
  });
  return { ...c, items, ready: items.every((i) => i.done || i.na), leadId: c.kind === 'owner_onboarding' ? f.lead?.id ?? null : null };
}

async function viewTx(tx: Tx, c: Row & { subject: string }): Promise<ChecklistView> {
  return view(c, (await factsTx(tx, [c])).get(c.id)!);
}

export function getChecklist(db: Db, tenantId: string, id: string) {
  return run(db, tenantId, async (tx) => viewTx(tx, await loadTx(tx, id)));
}

/**
 * Every open checklist, and the most recent approved ones (approvedTotal says how many there are in all),
 * in a fixed number of queries however many there are.
 */
export function listChecklists(db: Db, tenantId: string, kind?: ChecklistKind, approvedLimit = 100) {
  return run(db, tenantId, async (tx) => {
    const k = kind ? sql`and c.kind = ${kind}` : sql``;
    const open = await rows<Row & { subject: string }>(tx, sql`${base} where c.status = 'open' ${k} order by c.created_at desc limit 2000`);
    const approved = await rows<Row & { subject: string }>(tx, sql`${base} where c.status = 'approved' ${k} order by c.approved_at desc limit ${approvedLimit}`);
    const [n] = await rows<{ n: number }>(tx, sql`select count(*)::int as n from property.checklists c where c.status = 'approved' ${k}`);
    const all = [...open, ...approved];
    const facts = await factsTx(tx, all);
    return { rows: all.map((c) => view(c, facts.get(c.id)!)), approvedTotal: n!.n, approvedShown: approved.length };
  });
}

const tickSchema = z.object({ key: z.string().min(1).max(40), done: z.boolean(), na: z.boolean().default(false), note: z.string().trim().max(1000).optional(), documentId: z.uuid().nullish() });

/** Tick an item (with a note or a document), mark it not needed (a reason is required), or untick it. */
export function tickChecklistItem(db: Db, tenantId: string, actor: Actor, id: string, input: z.input<typeof tickSchema>) {
  const t = tickSchema.parse(input);
  return run(db, tenantId, async (tx) => {
    const by = member(actor);
    const c = await loadTx(tx, id, true);
    if (c.status === 'approved') throw new OrgError('This checklist is approved and cannot change.', 'conflict');
    const item = c.items.find((i) => i.key === t.key);
    if (!item) throw new OrgError('Item not found.', 'not_found');
    if (t.na && !item.allowNa) throw new OrgError('This item is always needed.', 'invalid');
    if (t.na && (!t.note || t.note.length < 3)) throw new OrgError('Say why it is not needed.', 'invalid');
    if (item.auto && t.done && !t.na) throw new OrgError('This item ticks itself when the record exists.', 'invalid');
    if (t.done && !t.na && item.needsDoc && !t.documentId && !item.documentId) throw new OrgError('Attach the document that proves it.', 'invalid');
    if (t.documentId) {
      const [d] = await rows<{ id: string }>(tx, sql`select id from property.documents where id = ${t.documentId} and removed_at is null`);
      if (!d) throw new OrgError('Document not found.', 'not_found');
    }
    const items = c.items.map((i) => i.key !== t.key ? i : {
      ...i, done: t.done || t.na, na: t.na, by: t.done || t.na ? by : null, at: t.done || t.na ? new Date().toISOString() : null,
      note: t.note || (t.done ? i.note : null) || null, documentId: t.documentId ?? (t.done ? i.documentId : null) ?? null,
    });
    await tx.execute(sql`update property.checklists set items = ${JSON.stringify(items)}::text::jsonb, updated_at = now() where id = ${c.id}`);
    await audit(tx, tenantId, actor, { type: 'checklist', id: c.id }, 'checklist.ticked', { key: t.key, done: t.done, na: t.na });
  });
}

/** A second person approves once every item is done or not needed. Onboarding: "approved for marketing". The home is then listed by itself. */
export function approveChecklist(db: Db, tenantId: string, actor: Actor, id: string, opts: { useOwnerPhotos?: boolean } = {}) {
  return run(db, tenantId, async (tx) => {
    const by = member(actor);
    const c = await loadTx(tx, id, true);
    if (c.status === 'approved') throw new OrgError('Already approved.', 'conflict');
    const v = await viewTx(tx, c);
    const open = v.items.filter((i) => !i.done && !i.na);
    if (open.length) throw new OrgError(`Still to do: ${open.map((i) => i.label).slice(0, 3).join('; ')}${open.length > 3 ? ` and ${open.length - 3} more` : ''}.`, 'invalid');
    // QA JG-G-10: the approver must not have started the list or ticked any step of it.
    const tickers = new Set(c.items.map((i) => i.by).filter(Boolean));
    if ((await settingTx(tx, P.complianceSecondPerson)) && (c.created_by === by || tickers.has(by))) {
      throw new OrgError('A different person approves: someone who did not start the checklist or tick any of its steps.', 'forbidden');
    }
    // Freeze the automatic items as they stand, so the approved record shows what was true.
    const frozen = v.items.map(({ detail, ...i }) => (i.auto && !i.na ? { ...i, note: detail ?? i.note ?? null, at: i.at ?? new Date().toISOString() } : i));
    await tx.execute(sql`update property.checklists set items = ${JSON.stringify(frozen)}::text::jsonb, status = 'approved', approved_by = ${by}, approved_at = now(), updated_at = now() where id = ${c.id}`);
    await audit(tx, tenantId, actor, { type: 'checklist', id: c.id }, 'checklist.approved', { kind: c.kind });
    return listAfterApprovalTx(tx, tenantId, actor, c.id, opts.useOwnerPhotos ?? false);
  });
}

/** Why a unit cannot be marketed yet, or null. Used when a listing is published. */
export async function marketingBlockTx(tx: Tx, unitId: string): Promise<string | null> {
  const [u] = await rows<{ property_id: string }>(tx, sql`select property_id from property.units where id = ${unitId}`);
  if (!u) return 'Unit not found.';
  const [ok] = await rows<{ id: string }>(tx, sql`select id from property.checklists where kind = 'owner_onboarding' and subject_id = ${u.property_id} and status = 'approved' limit 1`);
  if (!ok && (await settingTx(tx, P.requireOnboardingApproval))) return 'This property is not approved for marketing yet: finish and approve its onboarding checklist (Onboarding).';
  const [turn] = await rows<{ id: string }>(tx, sql`select id from property.checklists where kind = 'turnover' and subject_id = ${unitId} and status = 'open' limit 1`);
  if (turn && (await settingTx(tx, P.requireTurnoverApproval))) return 'This home is in turnover: finish and approve the turnover checklist before re-listing.';
  return null;
}

/** IABS given to an owner lead (also logged as a notice delivery). */
export function recordLeadIabs(db: Db, tenantId: string, actor: Actor, leadId: string, method: 'email' | 'in_person' | 'website' | 'mail') {
  return run(db, tenantId, (tx) => recordLeadIabsTx(tx, tenantId, actor, leadId, method));
}

export async function recordLeadIabsTx(tx: Tx, tenantId: string, actor: Actor, leadId: string, method: 'email' | 'in_person' | 'website' | 'mail') {
  {
    const by = member(actor);
    const [l] = await rows<{ name: string; given: string | null }>(tx, sql`select name, iabs_given_at::text as given from property.owner_leads where id = ${z.uuid().parse(leadId)} for update`);
    if (!l) throw new OrgError('Lead not found.', 'not_found');
    if (l.given) return; // Already recorded: one delivery on the notice log (QA JG-G-14).
    await tx.execute(sql`update property.owner_leads set iabs_given_at = now(), updated_at = now() where id = ${leadId}`);
    await tx.execute(sql`insert into property.notice_deliveries (tenant_id, notice, to_name, lead_id, method, given_on, created_by)
      values (${tenantId}, 'iabs', ${l.name}, ${leadId}, ${z.enum(['email', 'in_person', 'website', 'mail']).parse(method)}, ${await today(tx)}, ${by})`);
    await audit(tx, tenantId, actor, { type: 'owner_lead', id: leadId }, 'owner_lead.iabs');
  }
}

/** Properties with no onboarding at all yet, to start one. */
export function propertiesWithoutOnboarding(db: Db, tenantId: string) {
  return run(db, tenantId, (tx) => rows<{ id: string; name: string }>(tx, sql`select p.id, p.name from property.properties p
    where not exists (select 1 from property.checklists c where c.kind = 'owner_onboarding' and c.subject_id = p.id) order by p.name limit 5000`));
}

