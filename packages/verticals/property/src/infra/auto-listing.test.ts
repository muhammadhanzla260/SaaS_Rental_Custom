/** Approved, then listed, without anyone typing the listing again. */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { sql } from 'drizzle-orm';
import { customerSchema } from '@rental/kernel';
import { createCustomer, getFile } from '@rental/platform';
import { withTenant } from '@rental/platform-db';
import { schema, setupWorkspace, testDb } from '../testing';
import { listListings, publicListings, setListingStatus } from './applications';
import { listApprovedHome, listingPlan, listingStates } from './auto-listing';
import { setPropertySetting } from './config';
import { uploadDocument } from './documents';
import { approveChecklist, createChecklistTx } from './onboarding';
import { markOwnerLeadSigned } from './owner-agreements';
import { createOwnerLead } from './owner-leads';
import { createLease, setupTrustAccounting } from './setup';
import { P } from '../domain/settings';

const app = testDb(process.env.DATABASE_URL!, { max: 4 });
const owner = testDb(process.env.DATABASE_URL_OWNER!, { max: 1 });
const db = app.db;
const run = randomUUID().slice(0, 8);
const me = { type: 'user' as const, userId: `al-${run}`, role: 'owner' };
const second = { ...me, userId: `al2-${run}` };
const slug = `al-${run}`;
let T = '';
let n = 0;
const q = <R extends Record<string, unknown>>(query: ReturnType<typeof sql>) => withTenant(db, T, async (tx) => Array.from(await tx.execute<R>(query)));
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');

async function home(over: Partial<Parameters<typeof createOwnerLead>[3]> = {}) {
  const lead = await createOwnerLead(db, T, me, { name: 'Pia Owner', email: `pia-${++n}-${run}@example.test`, phone: '+12105550150', propertyAddress: `${n} First St`, beds: 3, baths: 2, sqft: 1500, rentEstimateMinor: 180_000, setup: { use: 'residential' }, ...over });
  const photo = await uploadDocument(db, T, me, { subjectType: 'owner_lead', subjectId: lead, kind: 'photo' }, { filename: 'front.png', mime: 'image/png', bytes: png });
  const { propertyId } = await markOwnerLeadSigned(db, T, me, lead);
  const [u] = await q<{ id: string }>(sql`select id from property.units where property_id = ${propertyId}`);
  const [c] = await q<{ id: string }>(sql`select id from property.checklists where subject_id = ${propertyId} and kind = 'owner_onboarding'`);
  return { propertyId: propertyId!, unitId: u!.id, checklist: c!.id, photo };
}
/** Every step out of the way: what the steps need has its own tests. */
const finish = (id: string) => owner.client`update property.checklists set items = (select jsonb_agg(i || '{"done":true,"na":true}'::jsonb) from jsonb_array_elements(items) i) where id = ${id}`;
const live = async () => (await publicListings(db, slug))!.listings;

beforeAll(async () => {
  for (const u of [me, second]) await owner.db.insert(schema.users).values({ id: u.userId, name: u.userId, email: `${u.userId}@example.test` });
  T = (await setupWorkspace(db, { userId: me.userId }, { slug, name: 'Auto' })).id;
  const bank = { institution: 'Bank', title: 'T', routingNumber: '111000025', accountNumber: '000123456' };
  await expect(setupTrustAccounting(db, T, me, { trust: { ...bank, routingNumber: '0256019062564' }, operating: bank })).rejects.toThrow(/exactly 9 digits/);
  await setupTrustAccounting(db, T, me, { trust: bank, operating: bank });
});
afterAll(async () => { await app.client.end(); await owner.client.end(); });

describe('approved, then listed', () => {
  it('goes live from what is on file, with the owner photos only when the approver says so', async () => {
    const h = await home();
    await expect(approveChecklist(db, T, second, h.checklist)).rejects.toThrow(/Still to do/);
    expect(await live()).toEqual([]);
    await finish(h.checklist);
    expect(await listingPlan(db, T, h.checklist)).toMatchObject({ list: true, rent: 180_000, deposit: 180_000, headline: expect.stringMatching(/^3-bedroom home for rent in /), ownerPhotos: [expect.any(String)] });
    expect(await approveChecklist(db, T, second, h.checklist, { useOwnerPhotos: true })).toMatchObject({ live: true, text: expect.stringMatching(/live on your rentals page at \$1,800\.00/) });
    const [l, ...more] = await live();
    expect(more).toEqual([]);
    expect(l).toMatchObject({ rent: '180000', deposit: '180000', beds: '3.0', baths: '2.0', sqft: 1500 });
    expect(l!.photos).toHaveLength(1);
    expect((await getFile(db, T, l!.photos[0]!))!.isPublic).toBe(true);
    // The owner's own file stays private.
    const [doc] = await q<{ pub: boolean }>(sql`select f.is_public as pub from property.documents d join public.files f on f.id = d.file_id where d.id = ${h.photo}`);
    expect(doc!.pub).toBe(false);
    expect((await listingStates(db, T))[h.propertyId]).toBe('live');
    await expect(approveChecklist(db, T, second, h.checklist)).rejects.toThrow(/Already approved/);
    expect((await listApprovedHome(db, T, me, h.propertyId)).text).toMatch(/already listed/);
    expect(await live()).toHaveLength(1);

    const other = await home();
    await finish(other.checklist);
    expect((await approveChecklist(db, T, second, other.checklist))!.text).toMatch(/Add photos/);
    expect((await live()).find((x) => x.id !== l!.id)!.photos).toEqual([]);
  });

  it('never lists a home with a tenant, without a rent, or when switched off, and approval still works', async () => {
    const rented = await home();
    const tenant = (await createCustomer(db, T, me, customerSchema.parse({ firstName: 'Terry', lastName: 'T', email: `t-${run}@example.test`, address: { country: 'US' } }))).id;
    await createLease(db, T, me, { unitId: rented.unitId, tenantPartyId: tenant, startsOn: '2026-01-01', rentMinor: 100_000, chargePlacementFee: false });
    await finish(rented.checklist);
    expect(await approveChecklist(db, T, second, rented.checklist)).toMatchObject({ live: false, text: expect.stringMatching(/already has a tenant/) });

    const noRent = await home({ rentEstimateMinor: null });
    await finish(noRent.checklist);
    expect(await approveChecklist(db, T, second, noRent.checklist)).toMatchObject({ live: false, text: expect.stringMatching(/no rent on file/) });

    const off = await home();
    await finish(off.checklist);
    await setPropertySetting(db, T, me, P.autoListApproved.key, false);
    const before = (await live()).length;
    expect(await approveChecklist(db, T, second, off.checklist)).toBeNull();
    expect(await live()).toHaveLength(before);
    // One press still lists it.
    expect((await listingStates(db, T))[off.propertyId]).toBe('free');
    expect(await listApprovedHome(db, T, me, off.propertyId)).toMatchObject({ live: true });
    await setPropertySetting(db, T, me, P.autoListApproved.key, true);

    const waiting = await home();
    await expect(listApprovedHome(db, T, me, waiting.propertyId)).rejects.toThrow(/not approved for marketing/);
  });

  it('lists the home again after a turnover, from its last listing', async () => {
    const h = await home();
    await finish(h.checklist);
    const first = (await approveChecklist(db, T, second, h.checklist, { useOwnerPhotos: true }))!.listingId!;
    await setListingStatus(db, T, me, first, 'closed');
    const turn = await withTenant(db, T, (tx) => createChecklistTx(tx, T, 'system', { kind: 'turnover', subjectType: 'unit', subjectId: h.unitId, title: 'Turnover' }));
    await finish(turn);
    const again = await approveChecklist(db, T, second, turn);
    expect(again).toMatchObject({ live: true });
    expect(again!.listingId).not.toBe(first);
    const list = await listListings(db, T);
    const [a, b] = [list.find((l) => l.id === first)!, list.find((l) => l.id === again!.listingId)!];
    expect(b).toMatchObject({ status: 'published', headline: a.headline, rent: a.rent, photos: a.photos });
    expect(a.status).toBe('closed');
  });
});
