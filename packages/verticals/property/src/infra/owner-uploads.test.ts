import { randomUUID } from 'node:crypto';
import { afterAll, describe, expect, it } from 'vitest';
import { sql } from 'drizzle-orm';
import { customerSchema } from '@rental/kernel';
import { createCustomer, type UploadedFile } from '@rental/platform';
import { schema, setupWorkspace, testDb } from '../testing';
import { listDocuments, portalDocumentFile, portalDocuments, staffDocumentFile, updateDocument } from './documents';
import { listOwnerLeads, submitOwnerInquiry } from './owner-leads';
import { ownerUploadDocuments } from './owner-uploads';
import { createLease, createProperty, setupTrustAccounting } from './setup';

const app = testDb(process.env.DATABASE_URL!, { max: 4 });
const owner = testDb(process.env.DATABASE_URL_OWNER!, { max: 1 });
const db = app.db;
const jordan = { type: 'user' as const, userId: `ou-${randomUUID().slice(0, 8)}`, role: 'owner' };
const pdf = (filename = 'deed.pdf'): UploadedFile => ({ filename, mime: 'application/pdf', bytes: Buffer.from('%PDF-1.4\n% test\n') });
const jpg = (filename = 'front.jpg'): UploadedFile => ({ filename, mime: 'image/jpeg', bytes: Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]) });

afterAll(async () => { await app.client.end(); await owner.client.end(); });

async function workspace() {
  await owner.db.insert(schema.users).values({ id: jordan.userId, name: 'Jordan', email: `${jordan.userId}@example.test` }).onConflictDoNothing();
  const slug = `ou-${randomUUID().slice(0, 8)}`;
  const tenantId = (await setupWorkspace(db, { userId: jordan.userId }, {
    slug, name: 'Uploads', location: { name: 'Austin', code: 'AUS', address: { line1: '1', city: 'Austin', country: 'US', lat: 30, lng: -97 } },
  })).id;
  await owner.db.execute(sql`update tenants set verticals = array['property'] where id = ${tenantId}`);
  const bank = { institution: 'Bank', title: 'T', routingNumber: '111000025', accountNumber: '000123456' };
  await setupTrustAccounting(db, tenantId, jordan, { trust: bank, operating: bank });
  const person = async (who: string) => (await createCustomer(db, tenantId, jordan, customerSchema.parse({ firstName: who, lastName: 'P', email: `${who}-${randomUUID().slice(0, 6)}@example.test`, address: { country: 'US' } }))).id;
  const home = async (code: string, party: string) => createProperty(db, tenantId, jordan, { code, name: `${code} House`, line1: '1', city: 'Austin', region: 'TX', owners: [{ partyId: party, shareBp: 10_000 }], managementBp: 800, startsOn: '2020-01-01' });
  const [olive, oscar, terry] = [await person('olive'), await person('oscar'), await person('terry')];
  const a = await home('A', olive);
  const b = await home('B', oscar);
  await createLease(db, tenantId, jordan, { unitId: a.unitId, tenantPartyId: terry, startsOn: '2025-01-01', rentMinor: 150_000, chargePlacementFee: false });
  return { slug, tenantId, olive, oscar, terry, a, b };
}

describe('files with the public owner inquiry', () => {
  it('works without files, and keeps photos and papers on the lead for the office only', async () => {
    const w = await workspace();
    const plain = (await submitOwnerInquiry(db, w.slug, { name: 'No Files', email: 'n@example.test' }))!;
    expect(await listDocuments(db, w.tenantId, { subjectType: 'owner_lead', subjectId: plain })).toHaveLength(0);

    const id = (await submitOwnerInquiry(db, w.slug, { name: 'Pat Photos', email: 'p@example.test' }, { photos: [jpg(), jpg('back.jpg')], papers: [pdf()] }))!;
    const docs = await listDocuments(db, w.tenantId, { subjectType: 'owner_lead', subjectId: id });
    expect(docs.map((d) => d.title).sort()).toEqual(['back', 'deed', 'front']);
    expect(docs.every((d) => !d.shareOwner && !d.shareTenant && d.subject === 'Owner lead: Pat Photos' && d.by === 'Inquiry form')).toBe(true);
    expect((await staffDocumentFile(db, w.tenantId, docs[0]!.id))?.bytes.length).toBeGreaterThan(0);
    for (const [kind, party] of [['owner', w.olive], ['tenant', w.terry]] as const) expect(await portalDocuments(db, w.tenantId, kind, party)).toHaveLength(0);
    await expect(updateDocument(db, w.tenantId, jordan, docs[0]!.id, { title: 'x', kind: 'photo', shareOwner: true, shareTenant: false })).rejects.toThrow(/cannot be shown/);
  });

  it('refuses too many or unsafe files, and then saves no lead at all', async () => {
    const w = await workspace();
    const send = (files: Parameters<typeof submitOwnerInquiry>[3]) => submitOwnerInquiry(db, w.slug, { name: 'Bad Files', email: 'b@example.test' }, files);
    await expect(send({ photos: Array.from({ length: 6 }, () => jpg()) })).rejects.toThrow(/up to 5 photos/);
    await expect(send({ papers: Array.from({ length: 4 }, () => pdf()) })).rejects.toThrow(/up to 3 documents/);
    await expect(send({ photos: [pdf()] })).rejects.toThrow(/photos only/i);
    await expect(send({ papers: [{ filename: 'x.html', mime: 'text/html', bytes: Buffer.from('<script>') }] })).rejects.toThrow(/PDF or a photo/);
    await expect(send({ photos: [{ filename: 'x.svg', mime: 'image/svg+xml', bytes: Buffer.from('<svg/>') }] })).rejects.toThrow(/Upload a PDF/);
    await expect(send({ papers: [{ ...pdf(), bytes: Buffer.from('<html>') }] })).rejects.toThrow(/does not look like/);
    expect(await listOwnerLeads(db, w.tenantId)).toHaveLength(0);
  });
});

describe('uploads from the owner portal', () => {
  it('files them on the owner\'s own home: the office and that owner see them, others do not', async () => {
    const w = await workspace();
    const ids = await ownerUploadDocuments(db, w.tenantId, w.olive, { propertyId: w.a.propertyId, kind: 'photo', title: 'Kitchen' }, [jpg(), jpg()]);
    const office = await listDocuments(db, w.tenantId, { propertyId: w.a.propertyId });
    expect(office.map((d) => d.title).sort()).toEqual(['Kitchen (1)', 'Kitchen (2)']);
    expect(office[0]).toMatchObject({ by: 'The owner', shareOwner: true, shareTenant: false });
    expect((await portalDocuments(db, w.tenantId, 'owner', w.olive)).map((d) => d.id).sort()).toEqual([...ids].sort());
    for (const [kind, party] of [['owner', w.oscar], ['tenant', w.terry]] as const) expect(await portalDocumentFile(db, w.tenantId, kind, party, ids[0]!)).toBeNull();
  });

  it('refuses another owner\'s home, no home, no file, and papers sent as photos', async () => {
    const w = await workspace();
    const up = (input: Parameters<typeof ownerUploadDocuments>[3], files: UploadedFile[]) => ownerUploadDocuments(db, w.tenantId, w.olive, input, files);
    await expect(up({ propertyId: w.b.propertyId, kind: 'photo' }, [jpg()])).rejects.toThrow(/could not find that home/);
    await expect(up({ kind: 'photo' }, [jpg()])).rejects.toThrow(/Choose the home/);
    await expect(up({ propertyId: w.a.propertyId, kind: 'photo' }, [])).rejects.toThrow(/Choose a photo/);
    await expect(up({ propertyId: w.a.propertyId, kind: 'photo' }, [pdf()])).rejects.toThrow(/not a photo/);
    expect(await listDocuments(db, w.tenantId)).toHaveLength(0);
  });

  it('files a W-9 under the owner, and view-only staff cannot open it', async () => {
    const w = await workspace();
    const [id] = await ownerUploadDocuments(db, w.tenantId, w.olive, { propertyId: w.a.propertyId, kind: 'w9' }, [pdf('w9.pdf')]);
    expect((await listDocuments(db, w.tenantId))[0]).toMatchObject({ subjectType: 'owner', subjectId: w.olive, propertyId: null });
    expect(await staffDocumentFile(db, w.tenantId, id!)).toBeNull();
    expect(await staffDocumentFile(db, w.tenantId, id!, { sensitive: true })).not.toBeNull();
    expect(await portalDocumentFile(db, w.tenantId, 'owner', w.olive, id!)).not.toBeNull();
  });
});
