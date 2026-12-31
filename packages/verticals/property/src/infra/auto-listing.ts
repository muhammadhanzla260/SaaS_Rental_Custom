/**
 * From approved to listed, by itself: when the onboarding (or turnover) checklist is approved, the home goes on
 * the rentals page with what is already on file. A new home uses the owner's lead and proposal; a home between
 * tenants uses its last listing. The approver sees exactly what becomes public before approving (listingPlan).
 */
import { sql } from 'drizzle-orm';
import { z } from 'zod';
import { type Actor, OrgError, readFileBytes, storeFile } from '@rental/platform';
import type { Db, Tx } from '../db';
import { managementFee } from '../domain/money-rules';
import { P } from '../domain/settings';
import { insertListingTx, setListingStatusTx } from './applications';
import { settingTx } from './config';
import { notifyApproversTx, usdText } from './notices';
import { marketingBlockTx } from './onboarding';
import { run, today } from './run';

export type ListingPlan =
  | { list: false; why: string; listingId?: string }
  | { list: true; from: 'lead' | 'last_listing' | 'draft'; unitId: string; draftId: string | null; headline: string; description: string | null; rent: number; deposit: number;
      beds: number | null; baths: number | null; sqft: number | null; pets: string | null; photos: string[]; ownerPhotos: string[] };

type Last = { id: string; status: string; headline: string; description: string | null; rent: string; deposit: string; beds: string | null; baths: string | null; sqft: number | null; pets: string | null; photos: string[] };
type Lead = { beds: string | null; baths: string | null; sqft: number | null; rent: string | null; photos: string[] };
const rows = async <T>(tx: Tx, q: ReturnType<typeof sql>) => Array.from(await tx.execute(q)) as T[];
const num = (v: string | number | null) => (v === null ? null : Number(v));
const count = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;

async function planTx(tx: Tx, where: { propertyId: string } | { unitId: string }): Promise<ListingPlan> {
  const units = await rows<{ id: string; property_id: string; city: string; region: string; taken: boolean }>(tx, sql`
    select u.id, u.property_id, p.city, p.region, exists (select 1 from property.leases l where l.unit_id = u.id and l.status in ('draft', 'active')) as taken
    from property.units u join property.properties p on p.id = u.property_id and p.tenant_id = u.tenant_id
    where ${'unitId' in where ? sql`u.id = ${where.unitId}` : sql`u.property_id = ${where.propertyId}`}`);
  if (!units.length) return { list: false, why: 'This home has no unit to list.' };
  if (units.length > 1) return { list: false, why: 'This property has several units: add a listing for each one on Leasing.' };
  const u = units[0]!;
  if (u.taken) return { list: false, why: 'This home already has a tenant, so it is not listed.' };
  const [last] = await rows<Last>(tx, sql`select id, status, headline, description, rent_minor::text as rent, deposit_minor::text as deposit, beds::text, baths::text, sqft, pets, photo_file_ids::text[] as photos
    from property.listings where unit_id = ${u.id} order by (status = 'closed'), (status = 'draft'), created_at desc limit 1`);
  if (last?.status === 'published') return { list: false, why: 'This home is already listed.', listingId: last.id };
  if (last) {
    return { list: true, from: last.status === 'draft' ? 'draft' : 'last_listing', unitId: u.id, draftId: last.status === 'draft' ? last.id : null, headline: last.headline, description: last.description,
      rent: Number(last.rent), deposit: Number(last.deposit), beds: num(last.beds), baths: num(last.baths), sqft: last.sqft, pets: last.pets, photos: last.photos, ownerPhotos: [] };
  }
  // The lead that became this home; for a home added by hand, the owner's lead when it made no other home.
  const [lead] = await rows<Lead>(tx, sql`select o.beds::text, o.baths::text, o.sqft, coalesce((o.proposal->>'rentMinor')::bigint, o.recommended_rent_minor, o.rent_estimate_minor)::text as rent,
      coalesce((select array_agg(d.file_id::text order by d.created_at, d.id) from property.documents d join public.files f on f.id = d.file_id and f.tenant_id = d.tenant_id
        where d.subject_type = 'owner_lead' and d.subject_id = o.id and d.kind = 'photo' and d.removed_at is null and f.mime in ('image/jpeg', 'image/png', 'image/webp')), '{}') as photos
    from property.owner_leads o where o.stage = 'signed' and (o.property_setup->>'propertyId' = ${u.property_id}
      or (o.property_setup->>'propertyId' is null and exists (select 1 from property.ownership_sets os join property.ownership_shares s on s.ownership_set_id = os.id and s.tenant_id = os.tenant_id
        where os.property_id = ${u.property_id} and os.effective @> current_date and s.owner_party_id = o.owner_party_id)))
    order by (o.property_setup->>'propertyId' is null), o.signed_at desc limit 1`);
  const rent = Number(lead?.rent ?? 0);
  if (!lead || rent <= 0) return { list: false, why: 'There is no rent on file for this home: press New listing on Leasing and enter it.' };
  const beds = num(lead.beds), baths = num(lead.baths);
  const size = [beds ? count(beds, 'bedroom') : beds === 0 ? 'Studio' : null, baths ? count(baths, 'bathroom') : null, lead.sqft ? `${lead.sqft.toLocaleString('en-US')} square feet` : null].filter(Boolean).join(', ');
  return {
    list: true, from: 'lead', unitId: u.id, draftId: null, headline: `${beds ? `${beds}-bedroom home` : beds === 0 ? 'Studio' : 'Home'} for rent in ${u.city}`.slice(0, 120),
    // Facts about the home only: never who it would suit.
    description: `${size ? `${size}. ` : ''}${u.city}, ${u.region}.`,
    rent, deposit: managementFee(rent, await settingTx(tx, P.listingDepositBp)), beds, baths, sqft: lead.sqft, pets: null, photos: [], ownerPhotos: lead.photos.slice(0, 12),
  };
}

async function checklistHomeTx(tx: Tx, checklistId: string) {
  const [c] = await rows<{ subject_type: string; subject_id: string }>(tx, sql`select subject_type, subject_id from property.checklists where id = ${z.uuid().parse(checklistId)}`);
  if (!c) throw new OrgError('Checklist not found.', 'not_found');
  return c.subject_type === 'unit' ? { unitId: c.subject_id } : { propertyId: c.subject_id };
}

/** What approving this checklist will put on the rentals page, or why nothing will. Null when listing by itself is off. */
export function listingPlan(db: Db, tenantId: string, checklistId: string): Promise<ListingPlan | null> {
  return run(db, tenantId, async (tx) => ((await settingTx(tx, P.autoListApproved)) ? planTx(tx, await checklistHomeTx(tx, checklistId)) : null));
}

export type Listed = { live: boolean; text: string; listingId?: string };

async function listHomeTx(tx: Tx, tenantId: string, actor: Actor, where: { propertyId: string } | { unitId: string }, useOwnerPhotos: boolean): Promise<Listed> {
  const p = await planTx(tx, where);
  if (!p.list) return { live: p.listingId !== undefined, text: p.why, listingId: p.listingId };
  const block = await marketingBlockTx(tx, p.unitId);
  if (block) return { live: false, text: block };
  const id = p.draftId ?? await insertListingTx(tx, tenantId, actor, { unitId: p.unitId, headline: p.headline, description: p.description, rentMinor: p.rent, depositMinor: p.deposit,
    availableOn: await today(tx), beds: p.beds, baths: p.baths, sqft: p.sqft, pets: p.pets });
  if (!p.draftId) {
    // The owner's photos are private papers of the lead: the listing gets its own public copies, and only when the approver said so.
    const photos = [...p.photos];
    for (const fileId of useOwnerPhotos ? p.ownerPhotos : []) {
      const [f] = await rows<{ storage: string; storageKey: string | null; content: Buffer | null; filename: string; mime: string }>(tx, sql`select storage, storage_key as "storageKey", content, filename, mime from public.files where id = ${fileId}`);
      const bytes = f && (await readFileBytes(f));
      if (f && bytes) photos.push(await storeFile(tx, tenantId, actor.userId ?? null, { filename: f.filename, mime: f.mime, bytes: Buffer.from(bytes) }, 'listing_photo', true));
    }
    if (photos.length) await tx.execute(sql`update property.listings set photo_file_ids = string_to_array(${photos.join(',')}, ',')::uuid[] where id = ${id}`);
  }
  await setListingStatusTx(tx, tenantId, actor, id, 'published');
  const [l] = await rows<{ photos: number }>(tx, sql`select cardinality(photo_file_ids) as photos from property.listings where id = ${id}`);
  const todo = l!.photos ? '' : ' Add photos to it on Leasing.';
  await notifyApproversTx(tx, tenantId, { type: 'prop_deadline', key: `listed:${id}`, path: '/leasing', what: `${p.headline} is live on your rentals page at ${usdText(p.rent)} a month.${todo}` });
  return { live: true, text: `The home is live on your rentals page at ${usdText(p.rent)} a month.${todo}`, listingId: id };
}

/** Called when a checklist is approved, in the same transaction. */
export async function listAfterApprovalTx(tx: Tx, tenantId: string, actor: Actor, checklistId: string, useOwnerPhotos: boolean): Promise<Listed | null> {
  if (!(await settingTx(tx, P.autoListApproved))) return null;
  return listHomeTx(tx, tenantId, actor, await checklistHomeTx(tx, checklistId), useOwnerPhotos);
}

/** One press for a home approved earlier that is not listed. */
export function listApprovedHome(db: Db, tenantId: string, actor: Actor, propertyId: string, useOwnerPhotos = false) {
  return run(db, tenantId, async (tx) => {
    if (actor.type !== 'user' || !actor.userId) throw new OrgError('A team member must do this.', 'forbidden');
    await tx.execute(sql`select id from property.properties where id = ${z.uuid().parse(propertyId)} for update`);
    const r = await listHomeTx(tx, tenantId, actor, { propertyId }, useOwnerPhotos);
    if (!r.live) throw new OrgError(r.text, 'invalid');
    return r;
  });
}

/** Where each property stands after approval: live, or free to be listed. */
export function listingStates(db: Db, tenantId: string): Promise<Record<string, 'live' | 'rented' | 'free'>> {
  return run(db, tenantId, async (tx) => Object.fromEntries((await rows<{ id: string; state: 'live' | 'rented' | 'free' }>(tx, sql`select p.id,
    case when exists (select 1 from property.leases l where l.property_id = p.id and l.status in ('draft', 'active')) then 'rented'
      when exists (select 1 from property.listings g where g.property_id = p.id and g.status = 'published') then 'live' else 'free' end as state from property.properties p`)).map((r) => [r.id, r.state])));
}
