/**
 * Leasing (Phase E): public listings, rental applications, the screening slot, the e-sign slot, the
 * disclosure gate and the move-in checklist. Screening and e-sign each have a test provider that says
 * TEST everywhere until real providers are chosen; adding one changes nothing else.
 *
 * Disclosure wording is a placeholder for Texas counsel to replace (Settings → Leasing). Each applicant
 * and signer records exactly which version they acknowledged.
 */
import { createHash, randomBytes } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { z } from 'zod';
import { customerSchema } from '@rental/kernel';
import { addPartyRoleTx } from '../books/party-roles';
import type { Db, Tx } from '../db';
import { decryptSecret, encryptSecret } from '@rental/platform-db';
import { type Actor, audit, createCustomerTx, getFile, OrgError, readFileBytes, storeFile, type UploadedFile } from '@rental/platform';
import { P } from '../domain/settings';
import { settingTx } from './config';
import { completeApplicationTx, feeOnlineBlockTx } from './application-payments';
import { appUrl, notifyApproversTx, notifyPartyTx, usdText } from './notices';
import { renderPdf } from './pdf';
import { fileBytesTx, requiredFormsTx } from './forms';
import { eventReviewTx } from './compliance';
import { marketingBlockTx } from './onboarding';
import { createLeaseTx, insertChargeTx } from './setup';
import { run, today } from './run';
import { openLinkOnly } from './link-open';

const hash = (t: string) => createHash('sha256').update(t).digest('hex');
const newToken = () => randomBytes(24).toString('base64url');
const member = (actor: Actor) => {
  if (actor.type !== 'user' || !actor.userId) throw new OrgError('A team member must do this.', 'forbidden');
  return actor.userId;
};
const rows = async <T>(tx: Tx, q: ReturnType<typeof sql>) => Array.from(await tx.execute(q)) as T[];
const SLUG = /^[a-z0-9-]{1,60}$/;

// --- disclosures ------------------------------------------------------------------------------------

const PLACEHOLDER = '\n\n[Placeholder wording: have Texas counsel review before use.]';
export const DEFAULT_DISCLOSURES: { stage: 'application' | 'lease'; title: string; body: string }[] = [
  { stage: 'application', title: 'Tenant selection criteria', body: 'We may decline an application for: rental history (evictions or unpaid rent), criminal history, poor credit, income below the amount shown on the listing, false or incomplete information, or failure to meet our guarantor rules. If you do not meet these criteria, you may not get your application fee back.' + PLACEHOLDER },
  { stage: 'application', title: 'Application fee', body: 'The application fee pays for processing and screening. It is not a deposit and is not refunded once screening has begun, except as the law requires.' + PLACEHOLDER },
  { stage: 'lease', title: 'Flood disclosure', body: 'Whether the landlord knows the home is in a 100-year floodplain, and whether it has flooded in the last five years. Most renter\'s insurance does not cover flood damage.' + PLACEHOLDER },
  { stage: 'lease', title: 'Owner and manager information', body: 'The name and address of the owner of record and of the company that manages the property, as the law requires.' + PLACEHOLDER },
  { stage: 'lease', title: 'Security devices and smoke alarms', body: 'The home has the door locks, viewers and smoke alarms the law requires. Tell us in writing if any does not work.' + PLACEHOLDER },
  { stage: 'lease', title: 'Lead-based paint (homes built before 1978)', body: 'Homes built before 1978 may contain lead-based paint. You receive the EPA pamphlet and any known information about lead in the home.' + PLACEHOLDER },
];

async function ensureDisclosuresTx(tx: Tx, tenantId: string) {
  const [any] = await rows<{ n: number }>(tx, sql`select count(*)::int as n from property.disclosures`);
  if (any!.n > 0) return;
  for (const [i, d] of DEFAULT_DISCLOSURES.entries()) {
    await tx.execute(sql`insert into property.disclosures (tenant_id, stage, title, body, sort, updated_by) values (${tenantId}, ${d.stage}, ${d.title}, ${d.body}, ${i}, 'system')`);
  }
}

export type Disclosure = { id: string; stage: 'application' | 'lease'; title: string; body: string; version: number; active: boolean };
async function disclosuresTx(tx: Tx, tenantId: string, stage?: 'application' | 'lease', activeOnly = true) {
  await ensureDisclosuresTx(tx, tenantId);
  return rows<Disclosure>(tx, sql`select id, stage, title, body, version, active from property.disclosures
    where (${stage ?? null}::text is null or stage = ${stage ?? null}) and (${!activeOnly} or active) order by stage, sort, title`);
}

/**
 * A lease counts as signed when a lease itself was signed: a completed packet holding a lease form or an
 * uploaded lease, or a lease form signed elsewhere and uploaded. A packet with only notices in it does not
 * count (QA QM-F-04).
 */
const leaseSignedSql = (leaseId: ReturnType<typeof sql> | string) => sql`(exists (select 1 from property.esign_requests e where e.lease_id = ${leaseId} and e.status = 'signed')
  or exists (select 1 from property.signing_packets k join property.packet_documents d on d.packet_id = k.id and d.tenant_id = k.tenant_id
    left join property.form_templates t on t.id = d.template_id and t.tenant_id = d.tenant_id
    left join property.documents x on x.id = d.source_document_id and x.tenant_id = d.tenant_id
    where k.subject_type = 'lease' and k.subject_id = ${leaseId} and k.status = 'completed' and (t.kind = 'lease' or (d.template_id is null and x.kind = 'lease')))
  or exists (select 1 from property.documents x join property.form_templates t on t.family_id = x.form_template_family and t.tenant_id = x.tenant_id
    where x.subject_type = 'lease' and x.subject_id = ${leaseId} and x.removed_at is null and t.kind = 'lease'))`;

/** The lease disclosures a tenant must tick before signing. */
export const leaseDisclosuresTx = (tx: Tx, tenantId: string) => disclosuresTx(tx, tenantId, 'lease');

export const listDisclosures = (db: Db, tenantId: string) => run(db, tenantId, (tx) => disclosuresTx(tx, tenantId, undefined, false));

const disclosureSchema = z.object({
  id: z.uuid().nullish(), stage: z.enum(['application', 'lease']),
  title: z.string().trim().min(1, 'Give it a title.').max(200), body: z.string().trim().min(10, 'Write the disclosure.').max(20_000), active: z.boolean().default(true),
});

/** Add or change a disclosure. Changing the wording makes a new version; past acknowledgements keep theirs. */
export function saveDisclosure(db: Db, tenantId: string, actor: Actor, input: z.input<typeof disclosureSchema>) {
  return run(db, tenantId, async (tx) => {
    const by = member(actor);
    const d = disclosureSchema.parse(input);
    await ensureDisclosuresTx(tx, tenantId);
    if (d.id) {
      const r = await tx.execute(sql`update property.disclosures set stage = ${d.stage}, title = ${d.title}, active = ${d.active}, updated_by = ${by}, updated_at = now(),
        version = version + (case when body <> ${d.body} then 1 else 0 end), body = ${d.body} where id = ${d.id} returning id`);
      if (!r.length) throw new OrgError('Disclosure not found.', 'not_found');
    } else {
      await tx.execute(sql`insert into property.disclosures (tenant_id, stage, title, body, active, sort, updated_by) values (${tenantId}, ${d.stage}, ${d.title}, ${d.body}, ${d.active}, 100, ${by})`);
    }
    await audit(tx, tenantId, actor, { type: 'workspace', id: tenantId }, 'disclosure.saved', { stage: d.stage, title: d.title });
  });
}

/**
 * Checks what was ticked against what is required now, and returns the record to keep. Forms send
 * "id:version" for the wording they showed; if the wording changed since, the person must read it again
 * (QA JG-08). Every version's text is kept in property.disclosure_versions.
 */
export function acknowledge(required: Disclosure[], given: string[]) {
  const seen = new Map(given.map((g) => { const [id, v] = g.split(':'); return [id!, v ? Number(v) : null] as const; }));
  const missing = required.filter((d) => !seen.has(d.id));
  if (missing.length) throw new OrgError(`Please read and tick: ${missing.map((d) => d.title).join(', ')}.`, 'invalid');
  const changed = required.filter((d) => seen.get(d.id) != null && seen.get(d.id) !== d.version);
  if (changed.length) throw new OrgError(`This wording was updated while you were reading: ${changed.map((d) => d.title).join(', ')}. Please read it again and tick it.`, 'conflict');
  const at = new Date().toISOString();
  return required.map((d) => ({ id: d.id, title: d.title, version: d.version, sha256: hash(d.body), at }));
}

// --- listings ---------------------------------------------------------------------------------------

const listingSchema = z.object({
  id: z.uuid().nullish(),
  unitId: z.uuid(),
  headline: z.string().trim().min(3, 'Write a short headline.').max(120),
  description: z.string().trim().max(8000).nullish().transform((v) => v || null),
  rentMinor: z.number().int().positive('Enter the rent.'),
  depositMinor: z.number().int().min(0).default(0),
  applicationFeeMinor: z.number().int().min(0).max(50_000).nullish(),
  availableOn: z.iso.date().nullish(),
  beds: z.number().min(0).max(20).nullish(), baths: z.number().min(0).max(20).nullish(), sqft: z.number().int().positive().max(100_000).nullish(),
  pets: z.string().trim().max(300).nullish().transform((v) => v || null),
});

export function saveListing(db: Db, tenantId: string, actor: Actor, input: z.input<typeof listingSchema>) {
  return run(db, tenantId, async (tx) => {
    member(actor);
    const l = listingSchema.parse(input);
    const [u] = await rows<{ property_id: string; label: string; name: string }>(tx, sql`select u.property_id, u.label, p.name from property.units u
      join property.properties p on p.id = u.property_id and p.tenant_id = u.tenant_id where u.id = ${l.unitId}`);
    if (!u) throw new OrgError('Unit not found.', 'not_found');
    if (l.id) {
      const fee = l.applicationFeeMinor ?? (await settingTx(tx, P.applicationFeeMinor));
      // A live listing moved to another home passes the marketing gate again (QA JG-G-07).
      const [cur] = await rows<{ status: string; unit_id: string }>(tx, sql`select status, unit_id from property.listings where id = ${l.id} for update`);
      if (cur?.status === 'published' && cur.unit_id !== l.unitId) {
        const block = await marketingBlockTx(tx, l.unitId);
        if (block) throw new OrgError(block, 'invalid');
      }
      const r = await tx.execute(sql`update property.listings set unit_id = ${l.unitId}, property_id = ${u.property_id}, headline = ${l.headline}, description = ${l.description},
        rent_minor = ${l.rentMinor}, deposit_minor = ${l.depositMinor}, application_fee_minor = ${fee}, available_on = ${l.availableOn ?? null},
        beds = ${l.beds ?? null}, baths = ${l.baths ?? null}, sqft = ${l.sqft ?? null}, pets = ${l.pets}, updated_at = now() where id = ${l.id} returning id`);
      if (!r.length) throw new OrgError('Listing not found.', 'not_found');
      return l.id;
    }
    return insertListingTx(tx, tenantId, actor, l);
  });
}

/** A new listing, as a draft. */
export async function insertListingTx(tx: Tx, tenantId: string, actor: Actor, input: Omit<z.input<typeof listingSchema>, 'id'>) {
  {
    const by = member(actor);
    const l = listingSchema.parse(input);
    const [u] = await rows<{ property_id: string; label: string; name: string }>(tx, sql`select u.property_id, u.label, p.name from property.units u
      join property.properties p on p.id = u.property_id and p.tenant_id = u.tenant_id where u.id = ${l.unitId}`);
    if (!u) throw new OrgError('Unit not found.', 'not_found');
    const fee = l.applicationFeeMinor ?? (await settingTx(tx, P.applicationFeeMinor));
    const base = `${u.name}-${u.label}`.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60) || 'home';
    const slug = `${base}-${randomBytes(2).toString('hex')}`;
    const [r] = await rows<{ id: string }>(tx, sql`insert into property.listings (tenant_id, slug, property_id, unit_id, headline, description, rent_minor, deposit_minor,
      application_fee_minor, available_on, beds, baths, sqft, pets, created_by)
      values (${tenantId}, ${slug}, ${u.property_id}, ${l.unitId}, ${l.headline}, ${l.description}, ${l.rentMinor}, ${l.depositMinor}, ${fee}, ${l.availableOn ?? null},
        ${l.beds ?? null}, ${l.baths ?? null}, ${l.sqft ?? null}, ${l.pets}, ${by}) returning id`);
    await audit(tx, tenantId, actor, { type: 'listing', id: r!.id }, 'listing.created', { headline: l.headline });
    return r!.id;
  }
}

export function setListingStatus(db: Db, tenantId: string, actor: Actor, id: string, status: 'draft' | 'published' | 'closed') {
  return run(db, tenantId, (tx) => setListingStatusTx(tx, tenantId, actor, id, status));
}

export async function setListingStatusTx(tx: Tx, tenantId: string, actor: Actor, id: string, status: 'draft' | 'published' | 'closed') {
  {
    member(actor);
    const s = z.enum(['draft', 'published', 'closed']).parse(status);
    if (s === 'published') {
      const [u] = await rows<{ unit_id: string; status: string }>(tx, sql`select unit_id, status from property.listings where id = ${id}`);
      if (u && u.status !== 'published') {
        const block = await marketingBlockTx(tx, u.unit_id);
        if (block) throw new OrgError(block, 'invalid');
      }
    }
    const r = await rows<{ id: string; headline: string }>(tx, sql`update property.listings set status = ${s}, updated_at = now(),
      published_at = case when ${s} = 'published' then coalesce(published_at, now()) else published_at end where id = ${id} returning id, headline`);
    if (!r.length) throw new OrgError('Listing not found.', 'not_found');
    // The broker checks a listing before it is marketed (plan page 10).
    if (s === 'published') await eventReviewTx(tx, tenantId, member(actor), { kind: 'before_marketing', subjectType: 'listing', subjectId: id, title: `Before marketing: ${r[0]!.headline}` });
    await audit(tx, tenantId, actor, { type: 'listing', id }, `listing.${s}`);
  }
}

const PHOTO = { 'image/jpeg': [0xff, 0xd8, 0xff], 'image/png': [0x89, 0x50, 0x4e, 0x47], 'image/webp': [0x52, 0x49, 0x46, 0x46] } as Record<string, number[]>;

/** Add a photo to a listing. Listing photos are public: anyone with the listing link sees them. */
export function addListingPhoto(db: Db, tenantId: string, actor: Actor, id: string, file: UploadedFile) {
  return run(db, tenantId, async (tx) => {
    const by = member(actor);
    const magic = PHOTO[file.mime];
    if (!magic || !magic.every((b, i) => file.bytes[i] === b)) throw new OrgError('Upload a JPEG, PNG or WebP photo.', 'invalid');
    if (file.bytes.length > 4 * 1024 * 1024) throw new OrgError('The photo is larger than 4 MB.', 'invalid');
    const [l] = await rows<{ n: number }>(tx, sql`select cardinality(photo_file_ids) as n from property.listings where id = ${id}`);
    if (!l) throw new OrgError('Listing not found.', 'not_found');
    if (l.n >= 12) throw new OrgError('A listing can have 12 photos.', 'invalid');
    const fileId = await storeFile(tx, tenantId, by, file, 'listing_photo', true);
    await tx.execute(sql`update property.listings set photo_file_ids = array_append(photo_file_ids, ${fileId}::uuid), updated_at = now() where id = ${id}`);
    return fileId;
  });
}

export function removeListingPhoto(db: Db, tenantId: string, actor: Actor, id: string, fileId: string) {
  return run(db, tenantId, async (tx) => {
    member(actor);
    await tx.execute(sql`update property.listings set photo_file_ids = array_remove(photo_file_ids, ${z.uuid().parse(fileId)}::uuid), updated_at = now() where id = ${id}`);
  });
}

export function listListings(db: Db, tenantId: string) {
  return run(db, tenantId, (tx) => rows<{ id: string; slug: string; status: string; headline: string; property: string; unit: string; unitId: string; rent: string; deposit: string; fee: string;
    availableOn: string | null; beds: string | null; baths: string | null; sqft: number | null; pets: string | null; description: string | null; photos: string[]; applications: number }>(tx, sql`
    select l.id, l.slug, l.status, l.headline, p.name as property, u.label as unit, l.unit_id as "unitId", l.rent_minor::text as rent, l.deposit_minor::text as deposit,
      l.application_fee_minor::text as fee, l.available_on::text as "availableOn", l.beds::text, l.baths::text, l.sqft, l.pets, l.description, l.photo_file_ids::text[] as photos,
      (select count(*)::int from property.applications a where a.listing_id = l.id) as applications
    from property.listings l join property.properties p on p.id = l.property_id and p.tenant_id = l.tenant_id
    join property.units u on u.id = l.unit_id and u.tenant_id = l.tenant_id order by (l.status = 'closed'), l.created_at desc`));
}

async function tenantBySlug(db: Db, slug: string) {
  if (!SLUG.test(slug)) return null;
  const [t] = await db.execute<{ id: string | null }>(sql`select app_tenant_id_by_slug(${slug}) as id`);
  return t?.id ?? null;
}

type PublicListing = { id: string; slug: string; headline: string; description: string | null; rent: string; deposit: string; fee: string; availableOn: string | null;
  beds: string | null; baths: string | null; sqft: number | null; pets: string | null; photos: string[]; city: string; region: string; line1: string };

/** Published listings of a workspace, for the public rentals page. No addresses beyond the street. */
export async function publicListings(db: Db, slug: string) {
  const tenantId = await tenantBySlug(db, slug);
  if (!tenantId) return null;
  return run(db, tenantId, async (tx) => {
    const [t] = await rows<{ name: string; phone: string | null; email: string | null; on: boolean }>(tx, sql`select name, phone, email::text as email, 'property' = any(verticals) as on from public.tenants where id = ${tenantId}`);
    if (!t?.on) return null;
    const listings = await rows<PublicListing>(tx, sql`
      select l.id, l.slug, l.headline, l.description, l.rent_minor::text as rent, l.deposit_minor::text as deposit, l.application_fee_minor::text as fee, l.available_on::text as "availableOn",
        l.beds::text, l.baths::text, l.sqft, l.pets, l.photo_file_ids::text[] as photos, p.city, p.region, p.line1
      from property.listings l join property.properties p on p.id = l.property_id and p.tenant_id = l.tenant_id where l.status = 'published' order by l.available_on nulls last, l.created_at desc`);
    return { tenantId, business: t.name, phone: t.phone, email: t.email, listings };
  });
}

/** One published listing with what an applicant must read. */
export async function publicListing(db: Db, slug: string, listingSlug: string) {
  const all = await publicListings(db, slug);
  const l = all?.listings.find((x) => x.slug === listingSlug);
  if (!all || !l) return null;
  return run(db, all.tenantId, async (tx) => ({
    ...all, listing: l, disclosures: await disclosuresTx(tx, all.tenantId, 'application'),
    incomeMultipleBp: await settingTx(tx, P.incomeMultipleBp), screening: await settingTx(tx, P.screeningRequired),
    feeBeforeScreening: await settingTx(tx, P.feeBeforeScreening),
    feeByCard: (await settingTx(tx, P.paymentMethods, (await rows<{ property_id: string }>(tx, sql`select property_id from property.listings where id = ${l.id}`))[0]!.property_id)).includes('card'),
    /** The fee can be paid online, so paying it is the last step of applying. */
    feeOnline: Number(l.fee) > 0 && !(await feeOnlineBlockTx(tx, all.tenantId, (await rows<{ property_id: string }>(tx, sql`select property_id from property.listings where id = ${l.id}`))[0]!.property_id)),
  }));
}

// --- applications -----------------------------------------------------------------------------------

export const SCREENING_CONSENT = 'I authorize the landlord and its screening company to obtain my credit report, rental and eviction history, and criminal background report to decide on this application, and to verify the information I gave.';

const applySchema = z.object({
  firstName: z.string().trim().min(1, 'Enter your first name.').max(80),
  lastName: z.string().trim().min(1, 'Enter your last name.').max(80),
  email: z.email('Enter a valid email.').max(200),
  phone: z.string().trim().min(7, 'Enter a phone number.').max(30),
  currentAddress: z.string().trim().min(5, 'Enter where you live now.').max(300),
  moveInOn: z.iso.date().nullish(),
  monthlyIncomeMinor: z.number().int().min(0).max(100_000_000).nullish(),
  employer: z.string().trim().max(200).nullish(),
  occupants: z.number().int().min(1).max(20).default(1),
  pets: z.string().trim().max(300).nullish(),
  message: z.string().trim().max(2000).nullish(),
  acknowledged: z.array(z.string()).default([]),
  screeningConsent: z.boolean().default(false),
});

/** A person applies through the public page. Their status link is returned once. */
export async function submitApplication(db: Db, slug: string, listingSlug: string, input: z.input<typeof applySchema>, ip: string | null) {
  const found = await publicListing(db, slug, listingSlug);
  if (!found) throw new OrgError('This home is no longer listed.', 'not_found');
  const a = applySchema.parse(input);
  const tenantId = found.tenantId;
  return run(db, tenantId, async (tx) => {
    if (a.moveInOn && a.moveInOn < (await today(tx))) throw new OrgError('Choose a move-in date from today on.', 'invalid');
    const disclosures = acknowledge(await disclosuresTx(tx, tenantId, 'application'), a.acknowledged);
    const screening = await settingTx(tx, P.screeningRequired);
    if (screening && !a.screeningConsent) throw new OrgError('Please agree to the screening check to apply.', 'invalid');
    const [l] = await rows<{ id: string; property_id: string; fee: string; headline: string }>(tx, sql`select id, property_id, application_fee_minor::text as fee, headline from property.listings where id = ${found.listing.id} and status = 'published'`);
    if (!l) throw new OrgError('This home is no longer listed.', 'not_found');
    const actor: Actor = { type: 'customer' };
    // The same person applying again (same name and email) stays one person; anyone else is a new record.
    const [same] = await rows<{ id: string }>(tx, sql`select id from public.customers where lower(email::text) = lower(${a.email})
      and lower(coalesce(first_name, '')) = lower(${a.firstName}) and lower(coalesce(last_name, '')) = lower(${a.lastName}) order by created_at limit 1`);
    const party = same ?? await createCustomerTx(tx, tenantId, actor, customerSchema.parse({ firstName: a.firstName, lastName: a.lastName, email: a.email, phone: a.phone, address: { country: 'US' } }));
    await addPartyRoleTx(tx, tenantId, actor, party.id, 'applicant');
    // Started before and never paid: the new one takes its place, so there is one to pay and one to review.
    await tx.execute(sql`update property.applications a set status = 'withdrawn', updated_at = now() where party_id = ${party.id} and listing_id = ${l.id} and completed_at is null and status = 'submitted'
      and not exists (select 1 from property.application_payments x where x.application_id = a.id and x.status in ('pending', 'settled'))`);
    const token = newToken();
    const [num] = await rows<{ n: string }>(tx, sql`select app_next_number('application', 'APP-', 5) as n`);
    const fee = Number(l.fee);
    const [row] = await rows<{ id: string }>(tx, sql`insert into property.applications (tenant_id, number, listing_id, property_id, party_id, details, move_in_on, monthly_income_minor,
      disclosures, screening_consent_text, screening_consent_at, ip, fee_minor, fee_status, status_token_hash)
      values (${tenantId}, ${num!.n}, ${l.id}, ${l.property_id}, ${party.id},
        ${JSON.stringify({ currentAddress: a.currentAddress, employer: a.employer ?? null, occupants: a.occupants, pets: a.pets ?? null, message: a.message ?? null, phone: a.phone, email: a.email })}::jsonb,
        ${a.moveInOn ?? null}, ${a.monthlyIncomeMinor ?? null}, ${JSON.stringify(disclosures)}::jsonb,
        ${a.screeningConsent ? SCREENING_CONSENT : null}, ${a.screeningConsent ? sql`now()` : null}, ${ip}, ${fee}, ${fee > 0 ? 'due' : 'none'}, ${hash(token)}) returning id`);
    await audit(tx, tenantId, actor, { type: 'application', id: row!.id }, 'application.submitted', { number: num!.n, listing: l.headline });
    await notifyPartyTx(tx, tenantId, { type: found.feeOnline ? 'prop_application_unfinished' : 'prop_application_received', partyId: party.id, key: `application:${row!.id}`, propertyId: l.property_id, portal: null,
      fields: { 'application.number': num!.n, 'listing.headline': l.headline, status_link: `${appUrl()}/apply/status/${token}`,
        'payment.amount': usdText(fee), 'fee.text': fee <= 0 ? '' : `The application fee is ${usdText(fee)}. We will tell you how to pay it.` } });
    // Paid online: the team hears about it once the fee is paid. Otherwise it is complete now.
    if (!found.feeOnline) await completeApplicationTx(tx, tenantId, row!.id);
    return { id: row!.id, number: num!.n, token, payNow: found.feeOnline };
  });
}

const STATUS_TEXT: Record<string, string> = {
  submitted: 'Received: we will review it soon.', screening: 'Being checked.', approved: 'Approved. We will be in touch about the lease.',
  denied: 'Not approved. We have emailed you the details.', withdrawn: 'Withdrawn.', leased: 'Approved, and the lease is under way.',
};

/** What the applicant sees on their status link. */
export async function applicationByToken(db: Db, token: string) {
  if (!/^[A-Za-z0-9_-]{20,64}$/.test(token)) return null;
  const [found] = await db.execute<{ tenant_id: string; application_id: string }>(sql`select * from property.application_for_token(${hash(token)})`);
  const ref = await openLinkOnly(db, found);
  if (!ref) return null;
  return run(db, ref.tenant_id, async (tx) => {
    const [a] = await rows<{ number: string; status: string; headline: string; business: string; phone: string | null; fee: string; fee_status: string; submitted: string; finished: boolean }>(tx, sql`
      select a.completed_at is not null as finished, a.number, a.status, l.headline, t.name as business, t.phone, a.fee_minor::text as fee, a.fee_status, a.created_at::date::text as submitted
      from property.applications a join property.listings l on l.id = a.listing_id and l.tenant_id = a.tenant_id join public.tenants t on t.id = a.tenant_id
      where a.id = ${ref.application_id}`);
    return a ? { ...a, statusText: !a.finished && a.status === 'submitted' ? 'One step left: pay the application fee.' : STATUS_TEXT[a.status] ?? a.status } : null;
  });
}

export function listApplications(db: Db, tenantId: string) {
  return run(db, tenantId, (tx) => rows<{ id: string; number: string; status: string; name: string; headline: string; submitted: string; fee_status: string; screening: string | null; income: string | null; rent: string;
    decisionDue: string | null; decisionLate: boolean; refundDue: string | null; refundLate: boolean; refundedAt: string | null; finished: boolean; feePayment: 'pending' | 'settled' | 'returned' | null }>(tx, sql`
    select a.completed_at is not null as finished, a.id, a.number, a.status, c.display_name as name, l.headline, a.created_at::date::text as submitted, a.fee_status, a.screening_result->>'recommendation' as screening,
      a.monthly_income_minor::text as income, l.rent_minor::text as rent, a.decision_due_on::text as "decisionDue",
      (a.status in ('submitted','screening') and a.decision_due_on < current_date) as "decisionLate", a.fee_refund_due_on::text as "refundDue",
      (a.fee_refund_due_on is not null and a.fee_refunded_at is null and a.fee_refund_due_on < current_date) as "refundLate", a.fee_refunded_at::date::text as "refundedAt",
      -- A fee paid online and still clearing is not "Due" (QA AM-R02): the same as the application page.
      (select x.status from property.application_payments x where x.application_id = a.id and x.status in ('pending', 'settled', 'returned') order by x.created_at desc limit 1) as "feePayment"
    from property.applications a join property.listings l on l.id = a.listing_id and l.tenant_id = a.tenant_id
    join public.customers c on c.id = a.party_id and c.tenant_id = a.tenant_id order by (a.status in ('submitted','screening','approved') and a.completed_at is not null) desc, (a.status = 'submitted') desc, a.created_at desc limit 200`));
}

export function applicationDetail(db: Db, tenantId: string, id: string) {
  return run(db, tenantId, async (tx) => {
    const [a] = await rows<{
      id: string; number: string; status: string; name: string; email: string | null; phone: string | null; party_id: string; details: Record<string, unknown>; move_in_on: string | null;
      income: string | null; disclosures: { title: string; version: number; at: string }[]; consent: string | null; consent_at: string | null; ip: string | null;
      fee: string; fee_status: string; screening_status: string | null; screening_provider: string | null; screening_ref: string | null; screening_result: Record<string, unknown> | null; decision_reason: string | null;
      decided_at: string | null; adverse_action_sent_at: string | null; lease_id: string | null; listing_id: string; headline: string; rent: string; deposit: string; unit_id: string; property_id: string; property: string; submitted: string;
      decision_due: string | null; decision_late: boolean; refund_due: string | null; refund_late: boolean; refunded_at: string | null; refund_note: string | null; fee_payment: 'pending' | 'settled' | 'returned' | null; finished: boolean;
    }>(tx, sql`
      select a.completed_at is not null as finished, a.id, a.number, a.status, c.display_name as name, c.email::text as email, c.phone, a.party_id, a.details, a.move_in_on::text, a.monthly_income_minor::text as income,
        a.disclosures, a.screening_consent_text as consent, to_char(a.screening_consent_at, 'YYYY-MM-DD HH24:MI TZ') as consent_at, a.ip, a.fee_minor::text as fee, a.fee_status,
        a.screening_status, a.screening_provider, a.screening_ref, a.screening_result, a.decision_reason, to_char(a.decided_at, 'YYYY-MM-DD') as decided_at, to_char(a.adverse_action_sent_at, 'YYYY-MM-DD') as adverse_action_sent_at,
        a.lease_id, a.listing_id, l.headline, l.rent_minor::text as rent, l.deposit_minor::text as deposit, l.unit_id, a.property_id, p.name as property, a.created_at::date::text as submitted,
        a.decision_due_on::text as decision_due, (a.status in ('submitted','screening') and a.decision_due_on < current_date) as decision_late,
        a.fee_refund_due_on::text as refund_due, (a.fee_refund_due_on is not null and a.fee_refunded_at is null and a.fee_refund_due_on < current_date) as refund_late,
        a.fee_refunded_at::date::text as refunded_at, a.fee_refund_note as refund_note,
        (select x.status from property.application_payments x where x.application_id = a.id and x.status in ('pending', 'settled', 'returned') order by x.created_at desc limit 1) as fee_payment
      from property.applications a join property.listings l on l.id = a.listing_id and l.tenant_id = a.tenant_id
      join property.properties p on p.id = a.property_id and p.tenant_id = a.tenant_id
      join public.customers c on c.id = a.party_id and c.tenant_id = a.tenant_id where a.id = ${id}`);
    if (!a) throw new OrgError('Application not found.', 'not_found');
    return { ...a, incomeMultipleBp: await settingTx(tx, P.incomeMultipleBp), screeningRequired: await settingTx(tx, P.screeningRequired), feeBeforeScreening: await settingTx(tx, P.feeBeforeScreening), feeOnline: !(await feeOnlineBlockTx(tx, tenantId, a.property_id)) };
  });
}

async function loadApplicationTx(tx: Tx, id: string) {
  const [a] = await rows<{ id: string; number: string; status: string; party_id: string; property_id: string; fee_status: string; screening_status: string | null; screening_consent_at: string | null;
    screening_provider: string | null; screening_result: { recommendation?: string } | null; headline: string; first: string; last: string; listing_id: string; finished: boolean }>(tx, sql`
    select a.completed_at is not null as finished, a.id, a.number, a.status, a.party_id, a.property_id, a.fee_status, a.screening_status, a.screening_consent_at::text, a.screening_provider, a.screening_result, l.headline,
      coalesce(c.first_name, c.display_name) as first, coalesce(c.last_name, '') as last, a.listing_id
    from property.applications a join property.listings l on l.id = a.listing_id and l.tenant_id = a.tenant_id
    join public.customers c on c.id = a.party_id and c.tenant_id = a.tenant_id where a.id = ${id} for update of a`);
  if (!a) throw new OrgError('Application not found.', 'not_found');
  return a;
}

/** Not paid, so not finished: there is nothing to review yet. */
function mustBeFinished(a: { finished: boolean }) {
  if (!a.finished) throw new OrgError('This application is not finished: the fee is not paid yet. If they paid you another way, mark the fee paid, or waive it.', 'invalid');
}

export function setApplicationFee(db: Db, tenantId: string, actor: Actor, id: string, status: 'paid' | 'waived' | 'due') {
  return run(db, tenantId, async (tx) => {
    member(actor);
    const s = z.enum(['paid', 'waived', 'due']).parse(status);
    const a = await loadApplicationTx(tx, id);
    if (s === 'due') {
      // Marked by mistake: owed again. Money that came in online is real, so that is refunded instead.
      const [online] = await rows(tx, sql`select 1 from property.application_payments where application_id = ${id} and status = 'settled'`);
      if (online) throw new OrgError('This fee was paid online. Refund it under Rent, Online payments.', 'invalid');
      if (!['paid', 'waived'].includes(a.fee_status) || !['submitted', 'screening'].includes(a.status)) throw new OrgError('This can no longer be undone.', 'invalid');
      await tx.execute(sql`update property.applications set fee_status = 'due', updated_at = now() where id = ${id}`);
      await audit(tx, tenantId, actor, { type: 'application', id }, 'application.fee_unmarked', { was: a.fee_status });
      return;
    }
    if (a.fee_status !== 'due') throw new OrgError('No fee is due on this application.', 'invalid');
    const [onWay] = await rows(tx, sql`select 1 from property.application_payments where application_id = ${id} and status = 'pending'`);
    if (onWay) throw new OrgError('The applicant already paid online and the bank is confirming it. This marks itself paid when the money arrives.', 'conflict');
    await tx.execute(sql`update property.applications set fee_status = ${s}, updated_at = now() where id = ${id}`);
    await completeApplicationTx(tx, tenantId, id);
    await audit(tx, tenantId, actor, { type: 'application', id }, `application.fee_${s}`);
  });
}

/** The screening provider port and a test provider. A real provider is another implementation. */
export type ScreeningResult = { recommendation: 'accept' | 'conditional' | 'decline'; creditScore: number | null; evictions: number; criminal: string; notes: string; provider: { name: string; address: string; phone: string } };
export interface ScreeningProvider { id: string; screen(applicant: { first: string; last: string; email: string | null }): Promise<{ ref: string; result: ScreeningResult }> }

export const testScreening: ScreeningProvider = {
  id: 'test',
  async screen(p) {
    // Names make the outcome predictable for trying it out: "Decline" or "Maybe" in the last name.
    const last = p.last.toLowerCase();
    const recommendation = last.includes('decline') ? 'decline' : last.includes('maybe') ? 'conditional' : 'accept';
    return {
      ref: `test_${randomBytes(6).toString('hex')}`,
      result: {
        recommendation, creditScore: recommendation === 'accept' ? 720 : recommendation === 'conditional' ? 610 : 520, evictions: recommendation === 'decline' ? 1 : 0,
        criminal: 'No records found (TEST)', notes: 'TEST screening report: no real check was made.',
        provider: { name: 'Test Screening Co. (TEST ONLY)', address: '1 Test Way, Austin, TX 78701', phone: '(555) 010-0000' },
      },
    };
  },
};

export function runScreening(db: Db, tenantId: string, actor: Actor, id: string, provider: ScreeningProvider = testScreening) {
  return run(db, tenantId, async (tx) => {
    member(actor);
    const a = await loadApplicationTx(tx, id);
    if (!['submitted', 'screening'].includes(a.status)) throw new OrgError('Only an open application can be screened.', 'invalid');
    mustBeFinished(a);
    if (!a.screening_consent_at) throw new OrgError('The applicant did not agree to screening.', 'invalid');
    if (a.fee_status === 'due' && (await settingTx(tx, P.feeBeforeScreening))) throw new OrgError('Mark the application fee paid or waived first.', 'invalid');
    if (a.screening_status === 'complete') throw new OrgError('This applicant was already screened.', 'conflict');
    const [c] = await rows<{ email: string | null }>(tx, sql`select email::text as email from public.customers where id = ${a.party_id}`);
    const r = await provider.screen({ first: a.first, last: a.last, email: c?.email ?? null });
    await tx.execute(sql`update property.applications set status = 'screening', screening_provider = ${provider.id}, screening_status = 'complete', screening_ref = ${r.ref},
      screening_result = ${JSON.stringify(r.result)}::jsonb, updated_at = now() where id = ${id}`);
    await audit(tx, tenantId, actor, { type: 'application', id }, 'application.screened', { provider: provider.id, recommendation: r.result.recommendation });
    return r.result;
  });
}

const outsideSchema = z.object({
  company: z.string().trim().min(2, 'Enter the screening company.').max(120),
  address: z.string().trim().min(5, "Enter the screening company's address (it goes in a decline notice).").max(300),
  phone: z.string().trim().min(7, "Enter the screening company's phone number (it goes in a decline notice).").max(40),
  recommendation: z.enum(['accept', 'conditional', 'decline']),
  creditScore: z.number().int().min(300).max(900).nullish(),
  evictions: z.number().int().min(0).max(50).default(0),
  criminal: z.string().trim().max(500).default('none reported'),
  notes: z.string().trim().max(2000).default(''),
});

/**
 * A report ordered on the screening company's own site, entered by staff (no connection needed). The
 * company's name, address and phone are kept because a decline that used the report must name them.
 */
export function recordScreeningResult(db: Db, tenantId: string, actor: Actor, id: string, input: z.input<typeof outsideSchema>, report?: { filename: string; mime: string; bytes: Buffer } | null) {
  return run(db, tenantId, async (tx) => {
    member(actor);
    const o = outsideSchema.parse(input);
    const a = await loadApplicationTx(tx, id);
    if (!['submitted', 'screening'].includes(a.status)) throw new OrgError('Only an open application can be screened.', 'invalid');
    mustBeFinished(a);
    if (!a.screening_consent_at) throw new OrgError('The applicant did not agree to screening.', 'invalid');
    if (a.fee_status === 'due' && (await settingTx(tx, P.feeBeforeScreening))) throw new OrgError('Mark the application fee paid or waived first.', 'invalid');
    if (a.screening_status === 'complete') throw new OrgError('This applicant was already screened.', 'conflict');
    const result: ScreeningResult = { recommendation: o.recommendation, creditScore: o.creditScore ?? null, evictions: o.evictions, criminal: o.criminal || 'none reported', notes: o.notes, provider: { name: o.company, address: o.address, phone: o.phone } };
    let ref: string | null = null;
    if (report) {
      // Kept with the applicant as a sensitive paper: only staff who manage properties can open it,
      // never the owner or the tenant portal.
      const maxMb = await settingTx(tx, P.documentMaxMb);
      if (report.mime !== 'application/pdf' || report.bytes.subarray(0, 5).toString('latin1') !== '%PDF-') throw new OrgError('Upload the screening report as a PDF.', 'invalid');
      if (report.bytes.length > maxMb * 1024 * 1024) throw new OrgError(`The file is larger than ${maxMb} MB.`, 'invalid');
      const fileId = await storeFile(tx, tenantId, actor.userId ?? null, report, 'property_document', false);
      const [doc] = await rows<{ id: string }>(tx, sql`insert into property.documents (tenant_id, file_id, subject_type, subject_id, property_id, kind, title, share_owner, share_tenant, created_by)
        values (${tenantId}, ${fileId}, 'tenant', ${a.party_id}, ${a.property_id}, 'id', ${'Screening report, application ' + a.number}, false, false, ${actor.userId!}) returning id`);
      ref = doc!.id;
    }
    await tx.execute(sql`update property.applications set status = 'screening', screening_provider = ${'outside:' + o.company}, screening_status = 'complete', screening_ref = ${ref},
      screening_result = ${JSON.stringify(result)}::jsonb, updated_at = now() where id = ${id}`);
    await audit(tx, tenantId, actor, { type: 'application', id }, 'application.screened', { provider: 'outside', recommendation: o.recommendation });
    return result;
  });
}

/** The FCRA adverse action notice, when a decline relied on a screening report. */
function adverseActionText(business: string, p: ScreeningResult['provider'], reason: string) {
  return `We are sorry: your application was not approved. ${reason ? `Reason: ${reason}. ` : ''}`
    + `This decision was based in whole or in part on information in a consumer report from ${p.name}, ${p.address}, ${p.phone}. `
    + `${p.name} did not make this decision and cannot tell you why it was made. You have the right to a free copy of your report from ${p.name} if you ask within 60 days, `
    + `and the right to dispute with ${p.name} the accuracy or completeness of any information in it. — ${business}`;
}

export function decideApplication(db: Db, tenantId: string, actor: Actor, id: string, input: { decision: 'approved' | 'denied'; reason?: string | null }) {
  return run(db, tenantId, async (tx) => {
    const by = member(actor);
    const decision = z.enum(['approved', 'denied']).parse(input.decision);
    const reason = z.string().trim().max(2000).nullish().parse(input.reason) || '';
    const a = await loadApplicationTx(tx, id);
    if (!['submitted', 'screening'].includes(a.status)) throw new OrgError('This application was already decided.', 'conflict');
    mustBeFinished(a);
    if (decision === 'approved' && (await settingTx(tx, P.screeningRequired)) && a.screening_status !== 'complete') throw new OrgError('Screen the applicant before approving.', 'invalid');
    if (decision === 'denied' && !reason) throw new OrgError('Write the reason for declining. It goes to the applicant.', 'invalid');
    const [who] = await rows<{ email: string | null }>(tx, sql`select email::text as email from public.customers where id = ${a.party_id}`);
    if (!who?.email) throw new OrgError('The applicant has no email address. Add one first: the decision notice must reach them.', 'invalid');
    const [t] = await rows<{ name: string }>(tx, sql`select name from public.tenants where id = ${tenantId}`);
    const usedReport = decision === 'denied' && a.screening_status === 'complete' && a.screening_result;
    const text = decision === 'approved'
      ? `Good news: your application ${a.number} for ${a.headline} has been approved. We will send you the lease to sign shortly.`
      : usedReport ? adverseActionText(t!.name, (a.screening_result as ScreeningResult).provider, reason) : `We are sorry: your application ${a.number} for ${a.headline} was not approved. Reason: ${reason}.`;
    const queued = await notifyPartyTx(tx, tenantId, { type: 'prop_application_decision', partyId: a.party_id, key: `decision:${id}`, propertyId: a.property_id, portal: null,
      fields: { 'application.number': a.number, 'listing.headline': a.headline, 'decision.text': text } });
    // The adverse action notice is recorded as sent only when it is really on its way (QA JG-04).
    if (usedReport && !queued) throw new OrgError('The decline notice could not be queued, so nothing was changed. Try again.', 'invalid');
    await tx.execute(sql`update property.applications set status = ${decision}, decision_reason = ${reason || null}, decided_by = ${by}, decided_at = now(),
      adverse_action_sent_at = ${usedReport ? sql`now()` : null}, updated_at = now(),
      fee_refund_due_on = case when ${decision === 'denied' && (await settingTx(tx, P.refundFeeWhenDeclined))} and fee_status = 'paid' and fee_minor > 0
        then current_date + ${await settingTx(tx, P.feeRefundDays)}::int end where id = ${id}`);
    await audit(tx, tenantId, actor, { type: 'application', id }, `application.${decision}`, { adverseAction: !!usedReport });
    return { adverseAction: !!usedReport };
  });
}

/** Record that a declined applicant's fee refund was sent. */
export function markFeeRefunded(db: Db, tenantId: string, actor: Actor, id: string, note: string) {
  return run(db, tenantId, async (tx) => {
    member(actor);
    const n = z.string().trim().min(3, 'Say how it was refunded (check number, card refund).').max(300).parse(note);
    const r = await rows(tx, sql`update property.applications set fee_refunded_at = now(), fee_refund_note = ${n}, updated_at = now()
      where id = ${z.uuid().parse(id)} and fee_refund_due_on is not null and fee_refunded_at is null returning id`);
    if (!r.length) throw new OrgError('No refund is owed on this application.', 'invalid');
    await audit(tx, tenantId, actor, { type: 'application', id }, 'application.fee_refunded');
  });
}

export function withdrawApplication(db: Db, tenantId: string, actor: Actor, id: string) {
  return run(db, tenantId, async (tx) => {
    member(actor);
    const a = await loadApplicationTx(tx, id);
    if (!['submitted', 'screening', 'approved'].includes(a.status)) throw new OrgError('This application is closed.', 'invalid');
    // Dropping an applicant after a bad report is acting on it: decline instead, so the FCRA notice goes out (QA JG-04).
    const rec = (a.screening_result as { recommendation?: string } | null)?.recommendation;
    if (a.status !== 'approved' && a.screening_status === 'complete' && rec && rec !== 'accept') {
      throw new OrgError('The screening report did not recommend accepting. Decline with a reason instead, so the applicant gets the notice the law requires.', 'invalid');
    }
    await tx.execute(sql`update property.applications set status = 'withdrawn', updated_at = now() where id = ${id}`);
    await audit(tx, tenantId, actor, { type: 'application', id }, 'application.withdrawn');
  });
}

const convertSchema = z.object({ startsOn: z.iso.date(), termEndsOn: z.iso.date().nullish(), rentMinor: z.number().int().positive(), depositMinor: z.number().int().min(0) });

/** An approved applicant becomes the tenant: the lease, the deposit bill, the move-in checklist; the listing closes. */
export async function leaseFromApplication(db: Db, tenantId: string, actor: Actor, id: string, input: z.input<typeof convertSchema>) {
  return run(db, tenantId, async (tx) => {
    member(actor);
    const c = convertSchema.parse(input);
    // All or nothing: the application row is locked, so a second press waits and then sees "leased".
    const a = await loadApplicationTx(tx, id);
    if (a.status !== 'approved') throw new OrgError(a.status === 'leased' ? 'This application was already turned into a lease.' : 'Approve the application first.', a.status === 'leased' ? 'conflict' : 'invalid');
    const [l] = await rows<{ unit_id: string }>(tx, sql`select unit_id from property.listings where id = ${a.listing_id}`);
    const leaseId = await createLeaseTx(tx, tenantId, actor, { unitId: l!.unit_id, tenantPartyId: a.party_id, startsOn: c.startsOn, termEndsOn: c.termEndsOn ?? undefined, rentMinor: c.rentMinor, chargePlacementFee: true });
    if (c.depositMinor > 0) await insertChargeTx(tx, tenantId, leaseId, 'deposit', c.depositMinor, c.startsOn);
    await tx.execute(sql`update property.applications set status = 'leased', lease_id = ${leaseId}, updated_at = now() where id = ${id}`);
    await tx.execute(sql`update property.listings set status = 'closed', updated_at = now() where id = ${a.listing_id}`);
    await checklistTx(tx, tenantId, leaseId);
    await eventReviewTx(tx, tenantId, member(actor), { kind: 'before_move_in', subjectType: 'lease', subjectId: leaseId, title: `Before move-in: ${a.first} ${a.last}, ${a.headline}`, dueOn: c.startsOn });
    await audit(tx, tenantId, actor, { type: 'application', id }, 'application.leased', { leaseId });
    return leaseId;
  });
}

// --- signing ----------------------------------------------------------------------------------------

async function leaseDocTx(tx: Tx, tenantId: string, leaseId: string, documentId: string) {
  const [d] = await rows<{ file_id: string; title: string }>(tx, sql`select file_id, title from property.documents where id = ${documentId} and subject_type = 'lease' and subject_id = ${leaseId} and removed_at is null`);
  if (!d) throw new OrgError('Upload the lease to this lease\'s documents first, then choose it.', 'invalid');
  return d;
}

/** Send a lease document to the tenant to sign through the e-sign provider (the test one for now). */
export function sendForSignature(db: Db, tenantId: string, actor: Actor, leaseId: string, documentId: string) {
  return run(db, tenantId, async (tx) => {
    const by = member(actor);
    const [l] = await rows<{ tenant_party_id: string; property_id: string; name: string }>(tx, sql`select l.tenant_party_id, l.property_id, p.name from property.leases l
      join property.properties p on p.id = l.property_id and p.tenant_id = l.tenant_id where l.id = ${leaseId} and l.status = 'active'`);
    if (!l) throw new OrgError('Lease not found.', 'not_found');
    const d = await leaseDocTx(tx, tenantId, leaseId, documentId);
    const bytes = await fileBytesTx(tx, tenantId, d.file_id);
    if (!bytes) throw new OrgError('The lease file is missing.', 'invalid');
    await tx.execute(sql`update property.esign_requests set status = 'void', note = 'Replaced by a new request' where lease_id = ${leaseId} and status = 'sent'`);
    const token = newToken();
    const days = await settingTx(tx, P.signLinkDays);
    const [r] = await rows<{ id: string }>(tx, sql`insert into property.esign_requests (tenant_id, lease_id, party_id, document_id, provider, token_hash, token_expires, document_sha256, created_by)
      values (${tenantId}, ${leaseId}, ${l.tenant_party_id}, ${documentId}, 'test', ${hash(token)}, now() + make_interval(days => ${days}), ${createHash('sha256').update(bytes).digest('hex')}, ${by}) returning id`);
    await audit(tx, tenantId, actor, { type: 'lease', id: leaseId }, 'lease.sent_for_signature', { documentId });
    const link = `${appUrl()}/sign/${token}`;
    await notifyPartyTx(tx, tenantId, { type: 'prop_sign_request', partyId: l.tenant_party_id, key: `sign:${r!.id}`, propertyId: l.property_id, portal: null, fields: { 'property.name': l.name, sign_link: link, 'sign.days': String(days) } });
    return { id: r!.id, link };
  });
}

/** Signed on paper in the office: recorded with a note; the lease disclosures count as acknowledged on paper. */
export function recordPaperSignature(db: Db, tenantId: string, actor: Actor, leaseId: string, documentId: string, note: string) {
  return run(db, tenantId, async (tx) => {
    const by = member(actor);
    const n = z.string().trim().min(3, 'Say who signed and where the paper copy is.').max(500).parse(note);
    const [l] = await rows<{ tenant_party_id: string }>(tx, sql`select tenant_party_id from property.leases where id = ${leaseId} and status = 'active'`);
    if (!l) throw new OrgError('Lease not found.', 'not_found');
    const d = await leaseDocTx(tx, tenantId, leaseId, documentId);
    const bytes = await fileBytesTx(tx, tenantId, d.file_id);
    const disclosures = (await disclosuresTx(tx, tenantId, 'lease')).map((x) => ({ id: x.id, title: x.title, version: x.version, sha256: hash(x.body), at: new Date().toISOString(), on: 'paper' }));
    await tx.execute(sql`update property.esign_requests set status = 'void', note = 'Signed on paper instead' where lease_id = ${leaseId} and status = 'sent'`);
    await tx.execute(sql`insert into property.esign_requests (tenant_id, lease_id, party_id, document_id, provider, status, document_sha256, disclosures, signed_at, note, created_by)
      values (${tenantId}, ${leaseId}, ${l.tenant_party_id}, ${documentId}, 'paper', 'signed', ${bytes ? createHash('sha256').update(bytes).digest('hex') : 'unknown'}, ${JSON.stringify(disclosures)}::jsonb, now(), ${n}, ${by})`);
    await audit(tx, tenantId, actor, { type: 'lease', id: leaseId }, 'lease.signed_on_paper', { documentId });
  });
}

async function esignByToken(db: Db, token: string) {
  if (!/^[A-Za-z0-9_-]{20,64}$/.test(token)) return null;
  const [r] = await db.execute<{ tenant_id: string; request_id: string }>(sql`select * from property.esign_for_token(${hash(token)})`);
  return openLinkOnly(db, r);
}

/** What the signer sees. */
export async function signingView(db: Db, token: string) {
  const ref = await esignByToken(db, token);
  if (!ref) return null;
  return run(db, ref.tenant_id, async (tx) => {
    const [e] = await rows<{ id: string; status: string; provider: string; signed_at: string | null; signer_name: string | null; tenant: string; property: string; title: string; business: string; lease_id: string }>(tx, sql`
      select e.id, e.status, e.provider, to_char(e.signed_at, 'YYYY-MM-DD HH24:MI TZ') as signed_at, e.signer_name, c.display_name as tenant, p.name as property, d.title, t.name as business, e.lease_id
      from property.esign_requests e join public.customers c on c.id = e.party_id and c.tenant_id = e.tenant_id
      join property.leases l on l.id = e.lease_id and l.tenant_id = e.tenant_id join property.properties p on p.id = l.property_id and p.tenant_id = l.tenant_id
      join property.documents d on d.id = e.document_id and d.tenant_id = e.tenant_id join public.tenants t on t.id = e.tenant_id where e.id = ${ref.request_id}`);
    return e ? { ...e, disclosures: await disclosuresTx(tx, ref.tenant_id, 'lease') } : null;
  });
}

/** The document being signed, for the signer to read. */
export async function signingDocument(db: Db, token: string) {
  const ref = await esignByToken(db, token);
  if (!ref) return null;
  const fileId = await run(db, ref.tenant_id, async (tx) => {
    const [d] = await rows<{ file_id: string }>(tx, sql`select d.file_id from property.esign_requests e join property.documents d on d.id = e.document_id and d.tenant_id = e.tenant_id where e.id = ${ref.request_id}`);
    return d?.file_id ?? null;
  });
  const f = fileId ? await getFile(db, ref.tenant_id, fileId) : null;
  const bytes = f ? await readFileBytes(f) : null;
  return f && bytes ? { filename: f.filename, mime: f.mime, bytes } : null;
}

/** The tenant signs: types their name, ticks each lease disclosure. A certificate PDF is kept with the lease. */
export async function signLease(db: Db, token: string, input: { name: string; acknowledged: string[]; agree: boolean; ip: string | null }) {
  const ref = await esignByToken(db, token);
  if (!ref) throw new OrgError('This signing link is not valid any more. Ask for a new one.', 'not_found');
  const name = z.string().trim().min(3, 'Type your full name to sign.').max(120).parse(input.name);
  if (!input.agree) throw new OrgError('Tick the box to sign.', 'invalid');
  const doc = await signingDocument(db, token);
  return run(db, ref.tenant_id, async (tx) => {
    const [e] = await rows<{ id: string; status: string; lease_id: string; party_id: string; document_sha256: string; tenant: string; property: string; title: string; business: string; number: string }>(tx, sql`
      select e.id, e.status, e.lease_id, e.party_id, e.document_sha256, c.display_name as tenant, p.name as property, d.title, t.name as business, l.number
      from property.esign_requests e join public.customers c on c.id = e.party_id and c.tenant_id = e.tenant_id
      join property.leases l on l.id = e.lease_id and l.tenant_id = e.tenant_id join property.properties p on p.id = l.property_id and p.tenant_id = l.tenant_id
      join property.documents d on d.id = e.document_id and d.tenant_id = e.tenant_id join public.tenants t on t.id = e.tenant_id where e.id = ${ref.request_id} for update of e`);
    if (!e) throw new OrgError('Not found.', 'not_found');
    if (e.status !== 'sent') throw new OrgError('This lease was already signed.', 'conflict');
    if (!doc || createHash('sha256').update(doc.bytes).digest('hex') !== e.document_sha256) throw new OrgError('The lease changed after it was sent. Ask for a new link.', 'conflict');
    // QA F-36: every part of the name on the lease must be typed (a middle name may be added), ignoring case and punctuation.
    const words = (s: string) => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^a-z0-9\s'-]/g, ' ').split(/\s+/).filter(Boolean);
    const typed = new Set(words(name));
    if (!words(e.tenant).every((w) => typed.has(w))) throw new OrgError(`Type your full name as it appears on the lease (${e.tenant}).`, 'invalid');
    const disclosures = acknowledge(await disclosuresTx(tx, ref.tenant_id, 'lease'), input.acknowledged);
    const at = new Date().toISOString();
    const pdf = renderPdf({
      title: 'Signature certificate', subtitle: [`${e.business} · lease ${e.number} · ${e.property}`, 'Signed electronically with Rent Hatch: the signer agreed to sign electronically, typed their name and ticked to sign.'],
      footer: `Certificate for ${e.title}`,
      blocks: [
        { kind: 'pairs', pairs: [['Document', e.title], ['Document fingerprint (SHA-256)', `${e.document_sha256.slice(0, 32)}…`], ['Signed by', name], ['Signer on file', e.tenant], ['Signed at (UTC)', at.replace('T', ' ').slice(0, 19)], ['IP address', input.ip ?? 'not recorded']] },
        { kind: 'heading', text: 'Disclosures acknowledged' },
        { kind: 'table', columns: [{ label: 'Disclosure', width: 4 }, { label: 'Version', width: 1, align: 'right' }], rows: disclosures.map((d) => [d.title, String(d.version)]) },
        { kind: 'text', size: 9, lines: ['The signer typed their name and ticked a box agreeing to sign the document above electronically.'] },
      ],
    });
    const actor: Actor = { type: 'user', userId: `tenant:${e.party_id}` };
    const fileId = await storeFile(tx, ref.tenant_id, null, { filename: `signature-certificate-${e.number}.pdf`, mime: 'application/pdf', bytes: pdf }, 'property_document', false);
    const [cert] = await rows<{ id: string }>(tx, sql`insert into property.documents (tenant_id, file_id, subject_type, subject_id, property_id, kind, title, share_owner, share_tenant, created_by)
      select ${ref.tenant_id}, ${fileId}, 'lease', ${e.lease_id}, l.property_id, 'lease', ${`Signature certificate, lease ${e.number}`}, false, true, ${actor.userId!}
      from property.leases l where l.id = ${e.lease_id} returning id`);
    await tx.execute(sql`update property.esign_requests set status = 'signed', signer_name = ${name}, signer_ip = ${input.ip}, signed_at = now(), disclosures = ${JSON.stringify(disclosures)}::jsonb,
      certificate_document_id = ${cert!.id} where id = ${e.id}`);
    // The tenant keeps a copy of what they signed, next to the certificate (QA AM-14).
    await tx.execute(sql`update property.documents set share_tenant = true where id = (select document_id from property.esign_requests where id = ${e.id})`);
    await audit(tx, ref.tenant_id, { type: 'customer' }, { type: 'lease', id: e.lease_id }, 'lease.signed', { requestId: e.id, provider: 'test' });
    return { leaseId: e.lease_id };
  });
}

export function leaseSigning(db: Db, tenantId: string, leaseId: string) {
  return run(db, tenantId, (tx) => rows<{ id: string; status: string; provider: string; title: string; signer_name: string | null; signed_at: string | null; sent_at: string; note: string | null; certificate_document_id: string | null }>(tx, sql`
    select e.id, e.status, e.provider, d.title, e.signer_name, to_char(e.signed_at, 'YYYY-MM-DD HH24:MI TZ') as signed_at, to_char(e.created_at, 'YYYY-MM-DD') as sent_at, e.note, e.certificate_document_id
    from property.esign_requests e join property.documents d on d.id = e.document_id and d.tenant_id = e.tenant_id where e.lease_id = ${leaseId} order by e.created_at desc`));
}

// --- move-in checklist --------------------------------------------------------------------------------

type Item = { key: string; label: string; auto?: boolean; done: boolean; by?: string | null; at?: string | null; note?: string | null };

async function checklistTx(tx: Tx, tenantId: string, leaseId: string) {
  const [c] = await rows<{ items: Item[]; completed_at: string | null }>(tx, sql`select items, completed_at::text from property.move_in_checklists where lease_id = ${leaseId}`);
  if (c) return c;
  const manual = await settingTx(tx, P.moveInItems);
  const items: Item[] = manual.map((label, i) => ({ key: `m${i + 1}`, label, done: false }));
  await tx.execute(sql`insert into property.move_in_checklists (tenant_id, lease_id, items) values (${tenantId}, ${leaseId}, ${JSON.stringify(items)}::jsonb) on conflict do nothing`);
  return { items, completed_at: null };
}

/** The checks made from the records: these cannot be ticked by hand. */
async function autoChecksTx(tx: Tx, leaseId: string): Promise<Item[]> {
  const [s] = await rows<{ signed: boolean; disclosures: boolean; deposit: boolean; rent: boolean; inspected: boolean; keys: boolean }>(tx, sql`
    select exists (select 1 from property.inspections where lease_id = ${leaseId} and kind = 'move_in' and status = 'final') as inspected,
      exists (select 1 from property.move_in_checklists where lease_id = ${leaseId} and keys_issued is not null) as keys,
      ${leaseSignedSql(leaseId)} as signed,
      (exists (select 1 from property.esign_requests where lease_id = ${leaseId} and status = 'signed' and jsonb_array_length(disclosures) >= (select count(*) from property.disclosures where stage = 'lease' and active))
        or exists (select 1 from property.packet_events e join property.signing_packets k on k.id = e.packet_id and k.tenant_id = e.tenant_id
          where k.subject_type = 'lease' and k.subject_id = ${leaseId} and k.status = 'completed' and e.event = 'signed'
            and jsonb_array_length(coalesce(e.detail->'disclosures', '[]'::jsonb)) >= (select count(*) from property.disclosures where stage = 'lease' and active))) as disclosures,
      not exists (select 1 from property.charges c where c.lease_id = ${leaseId} and c.code = 'deposit'
        and c.amount_minor > coalesce((select sum(a.amount_minor) from property.allocations a where a.charge_id = c.id and a.reversed_at is null), 0)) as deposit,
      exists (select 1 from property.allocations a join property.charges c on c.id = a.charge_id and c.tenant_id = a.tenant_id where c.lease_id = ${leaseId} and c.code = 'rent' and a.reversed_at is null) as rent`);
  // The forms required for every lease (Forms page), signed here or uploaded as signed elsewhere.
  // A move-in already finished stays finished: a form made required later applies to leases from then on.
  const [closed] = await rows(tx, sql`select 1 from property.move_in_checklists where lease_id = ${leaseId} and completed_at is not null`);
  const forms = closed ? [] : await requiredFormsTx(tx, { type: 'lease', id: leaseId });
  // What the tenant signs at move-in (the condition form): asked once the lease papers are out of the way.
  const moveIn = closed ? [] : await requiredFormsTx(tx, { type: 'lease', id: leaseId }, { stage: 'move_in' });
  const ok = (f: { status: string }) => ['signed', 'uploaded', 'given'].includes(f.status);
  return [
    { key: 'lease_signed', label: 'Lease signed', auto: true, done: s!.signed },
    ...(forms.length ? [{ key: 'lease_forms', label: `Required forms signed (${forms.filter((f) => ['signed', 'uploaded', 'given'].includes(f.status)).length} of ${forms.length})`, auto: true, done: forms.every((f) => ['signed', 'uploaded', 'given'].includes(f.status)) }] : []),
    { key: 'disclosures', label: 'Lease disclosures acknowledged', auto: true, done: s!.disclosures },
    { key: 'deposit', label: 'Security deposit paid', auto: true, done: s!.deposit },
    { key: 'first_rent', label: 'First rent paid', auto: true, done: s!.rent },
    { key: 'move_in_inspection', label: 'Move-in inspection finished (condition and photos)', auto: true, done: s!.inspected },
    ...(moveIn.length ? [{ key: 'move_in_forms', label: `Move-in forms signed: ${moveIn.map((f) => f.name).join(', ')} (${moveIn.filter(ok).length} of ${moveIn.length})`, auto: true, done: moveIn.every(ok) }] : []),
    { key: 'keys', label: 'Keys and access recorded', auto: true, done: s!.keys },
  ];
}

export function moveInChecklist(db: Db, tenantId: string, leaseId: string) {
  return run(db, tenantId, async (tx) => {
    const c = await checklistTx(tx, tenantId, leaseId);
    const [d] = await rows<{ keys: number | null; codes: string | null; utilities: Utility[] }>(tx, sql`select keys_issued as keys, access_codes_sealed as codes, utilities from property.move_in_checklists where lease_id = ${leaseId}`);
    let accessCodes: string | null = null;
    let accessCodesUnreadable = false;
    if (d?.codes) { try { accessCodes = decryptSecret(d.codes, undefined, `move-in:${tenantId}:${leaseId}`); } catch { accessCodesUnreadable = true; } }
    return { auto: await autoChecksTx(tx, leaseId), items: c.items, completedAt: c.completed_at, keysIssued: d?.keys ?? null, accessCodes, accessCodesUnreadable, utilities: d?.utilities ?? [] };
  });
}

export type Utility = { service: string; provider: string; inTenantName: boolean; account: string | null };
const moveInDetailsSchema = z.object({
  keysIssued: z.number().int().min(0).max(100),
  accessCodes: z.string().trim().max(500).optional(),
  utilities: z.array(z.object({ service: z.string().trim().min(1).max(40), provider: z.string().trim().max(80), inTenantName: z.boolean(), account: z.string().trim().max(60).nullable() })).max(10).default([]),
});

/** Keys handed over, door and gate codes (kept encrypted), and who holds each utility. */
export function saveMoveInDetails(db: Db, tenantId: string, actor: Actor, leaseId: string, input: z.input<typeof moveInDetailsSchema>) {
  const d = moveInDetailsSchema.parse(input);
  return run(db, tenantId, async (tx) => {
    member(actor);
    const c = await checklistTx(tx, tenantId, leaseId);
    if (c.completed_at) throw new OrgError('Move-in is already complete.', 'invalid');
    // QA JG-G-17: codes that cannot be read (e.g. after a key change) are kept, not wiped, when the field is left blank.
    let keepOld = false;
    if (!d.accessCodes) {
      const [old] = await rows<{ codes: string | null }>(tx, sql`select access_codes_sealed as codes from property.move_in_checklists where lease_id = ${leaseId}`);
      if (old?.codes) { try { decryptSecret(old.codes, undefined, `move-in:${tenantId}:${leaseId}`); } catch { keepOld = true; } }
    }
    const sealed = d.accessCodes ? encryptSecret(d.accessCodes, undefined, `move-in:${tenantId}:${leaseId}`) : null;
    await tx.execute(sql`update property.move_in_checklists set keys_issued = ${d.keysIssued}, utilities = ${JSON.stringify(d.utilities)}::text::jsonb,
      access_codes_sealed = case when ${keepOld} then access_codes_sealed else ${sealed} end, updated_at = now() where lease_id = ${leaseId}`);
    await audit(tx, tenantId, actor, { type: 'lease', id: leaseId }, 'lease.move_in_details', { keys: d.keysIssued, utilities: d.utilities.length });
  });
}

export function tickMoveInItem(db: Db, tenantId: string, actor: Actor, leaseId: string, key: string, done: boolean, note?: string | null) {
  return run(db, tenantId, async (tx) => {
    const by = member(actor);
    const c = await checklistTx(tx, tenantId, leaseId);
    if (c.completed_at) throw new OrgError('Move-in is already complete.', 'invalid');
    const items = c.items.map((i) => (i.key === key ? { ...i, done, by: done ? by : null, at: done ? new Date().toISOString() : null, note: note?.trim() || i.note || null } : i));
    if (!items.some((i) => i.key === key)) throw new OrgError('Item not found.', 'not_found');
    await tx.execute(sql`update property.move_in_checklists set items = ${JSON.stringify(items)}::jsonb, updated_at = now() where lease_id = ${leaseId}`);
  });
}

/** Move-in is complete only when the lease is signed, every lease disclosure acknowledged, and every item ticked. */
export function completeMoveIn(db: Db, tenantId: string, actor: Actor, leaseId: string) {
  return run(db, tenantId, async (tx) => {
    const by = member(actor);
    const c = await checklistTx(tx, tenantId, leaseId);
    if (c.completed_at) throw new OrgError('Move-in is already complete.', 'conflict');
    const open = [...(await autoChecksTx(tx, leaseId)), ...c.items].filter((i) => !i.done);
    if (open.length) throw new OrgError(`Still to do: ${open.map((i) => i.label).join(', ')}.`, 'invalid');
    await tx.execute(sql`update property.move_in_checklists set completed_at = now(), completed_by = ${by}, updated_at = now() where lease_id = ${leaseId}`);
    await audit(tx, tenantId, actor, { type: 'lease', id: leaseId }, 'lease.moved_in');
  });
}

export async function leasesForLeasing(db: Db, tenantId: string) {
  return run(db, tenantId, async (tx) => {
    const t = await today(tx);
    return rows<{ id: string; number: string; tenant: string; property: string; starts: string; signed: boolean; moved_in: boolean }>(tx, sql`
      select l.id, l.number, c.display_name as tenant, p.name as property, lower(l.occupancy)::text as starts,
        ${leaseSignedSql(sql`l.id`)} as signed,
        exists (select 1 from property.move_in_checklists m where m.lease_id = l.id and m.completed_at is not null) as moved_in
      from property.leases l join property.properties p on p.id = l.property_id and p.tenant_id = l.tenant_id
      join public.customers c on c.id = l.tenant_party_id and c.tenant_id = l.tenant_id
      where l.status = 'active' and (lower(l.occupancy) >= ${t}::date - 60 or exists (select 1 from property.move_in_checklists m where m.lease_id = l.id and m.completed_at is null))
      order by lower(l.occupancy) desc`);
  });
}

/** Units to list, vacant first. */
export function leasingUnits(db: Db, tenantId: string) {
  return run(db, tenantId, (tx) => rows<{ id: string; label: string; property: string; occupied: boolean }>(tx, sql`
    select u.id, u.label, p.name as property,
      exists (select 1 from property.leases l where l.unit_id = u.id and l.status = 'active') as occupied
    from property.units u join property.properties p on p.id = u.property_id and p.tenant_id = u.tenant_id
    order by 4, p.name, u.label`));
}

/** The heading of a lease on the leasing page. */
export function leasingLease(db: Db, tenantId: string, leaseId: string) {
  return run(db, tenantId, async (tx) => {
    const [l] = await rows<{ id: string; number: string; tenant: string; property: string; unit: string; starts: string; ends: string | null; rent: string; status: string }>(tx, sql`
      select l.id, l.number, c.display_name as tenant, p.name as property, u.label as unit, lower(l.occupancy)::text as starts, coalesce(l.term_ends_on, case when upper_inf(l.occupancy) then null else upper(l.occupancy) - 1 end)::text as ends, l.rent_minor::text as rent, l.status
      from property.leases l join property.properties p on p.id = l.property_id and p.tenant_id = l.tenant_id join property.units u on u.id = l.unit_id and u.tenant_id = l.tenant_id
      join public.customers c on c.id = l.tenant_party_id and c.tenant_id = l.tenant_id where l.id = ${leaseId}`);
    if (!l) throw new OrgError('Lease not found.', 'not_found');
    return l;
  });
}
