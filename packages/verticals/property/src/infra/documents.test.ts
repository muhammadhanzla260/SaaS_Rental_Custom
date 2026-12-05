import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { config } from 'dotenv';
import { afterAll, describe, expect, it } from 'vitest';
import { sql } from 'drizzle-orm';
import { customerSchema } from '@rental/core';
import { createCustomer, createDb, schema, setupOrganization, withTenant } from '@rental/db';
import { P } from '../domain/settings';
import { setPropertySetting } from './config';
import { listDocuments, portalDocumentFile, portalDocuments, removeDocument, staffDocumentFile, updateDocument, uploadDocument } from './documents';
import { queueScheduledNotices } from './notices';
import { run as runTx } from './run';
import { createLease, createProperty, setupTrustAccounting } from './setup';
import { listVendors, saveVendor, vendorBlockTx } from './vendors';

config({ path: resolve(import.meta.dirname, '../../../../../.env'), quiet: true });
const app = createDb(process.env.DATABASE_URL!, { max: 4 });
const owner = createDb(process.env.DATABASE_URL_OWNER!, { max: 1 });
const db = app.db;
const run = randomUUID().slice(0, 8);
const jordan = { type: 'user' as const, userId: `dj-${run}`, role: 'owner' };
const alex = { type: 'user' as const, userId: `da-${run}`, role: 'admin' };
const day = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);
const pdf = (name = 'lease.pdf') => ({ filename: name, mime: 'application/pdf', bytes: Buffer.from('%PDF-1.4\n% test\n') });

afterAll(async () => {
  await app.client.end();
  await owner.client.end();
});

async function workspace() {
  for (const u of [jordan, alex]) await owner.db.insert(schema.users).values({ id: u.userId, name: u.userId, email: `${u.userId}@example.test` }).onConflictDoNothing();
  const tenantId = (await setupOrganization(db, { userId: jordan.userId }, {
    slug: `dt-${randomUUID().slice(0, 8)}`, name: 'Docs',
    location: { name: 'Austin', code: 'AUS', address: { line1: '1', city: 'Austin', country: 'US', lat: 30, lng: -97 } },
  })).id;
  await owner.db.insert(schema.memberships).values({ tenantId, userId: alex.userId, role: 'admin' });
  const bank = { institution: 'Bank', title: 'T', routingNumber: '111000025', accountNumber: '000123456' };
  await setupTrustAccounting(db, tenantId, jordan, { trust: bank, operating: bank });
  const person = async (who: string) => (await createCustomer(db, tenantId, jordan, customerSchema.parse({ firstName: who, lastName: 'P', email: `${who}-${randomUUID().slice(0, 6)}@example.test`, address: { country: 'US' } }))).id;
  const home = async (code: string, ownerParty: string, tenantParty: string) => {
    const p = await createProperty(db, tenantId, jordan, { code, name: `${code} House`, line1: '1', city: 'Austin', region: 'TX', owners: [{ partyId: ownerParty, shareBp: 10_000 }], managementBp: 800, startsOn: '2020-01-01' });
    const leaseId = await createLease(db, tenantId, jordan, { unitId: p.unitId, tenantPartyId: tenantParty, startsOn: '2025-01-01', rentMinor: 150_000, chargePlacementFee: false });
    return { propertyId: p.propertyId, leaseId };
  };
  const [olive, oscar, terry, tina] = [await person('olive'), await person('oscar'), await person('terry'), await person('tina')];
  const a = await home('A', olive, terry);
  const b = await home('B', oscar, tina);
  return { tenantId, olive, oscar, terry, tina, a, b, person };
}

describe('documents', () => {
  it('shows each owner and tenant only what is shared with them', async () => {
    const w = await workspace();
    const lease = await uploadDocument(db, w.tenantId, jordan, { subjectType: 'lease', subjectId: w.a.leaseId, kind: 'lease', shareTenant: true, shareOwner: true }, pdf());
    const inspection = await uploadDocument(db, w.tenantId, jordan, { subjectType: 'property', subjectId: w.a.propertyId, kind: 'inspection', title: 'Move-in photos', shareOwner: true }, pdf('in.pdf'));
    await uploadDocument(db, w.tenantId, jordan, { subjectType: 'property', subjectId: w.a.propertyId, kind: 'invoice', title: 'Office only' }, pdf('x.pdf'));
    await uploadDocument(db, w.tenantId, jordan, { subjectType: 'lease', subjectId: w.b.leaseId, kind: 'lease', shareTenant: true, shareOwner: true }, pdf('b.pdf'));

    expect((await portalDocuments(db, w.tenantId, 'tenant', w.terry)).map((d) => d.id)).toEqual([lease]);
    expect((await portalDocuments(db, w.tenantId, 'owner', w.olive)).map((d) => d.id).sort()).toEqual([lease, inspection].sort());
    expect((await portalDocuments(db, w.tenantId, 'owner', w.oscar))).toHaveLength(1);
    // Another tenant cannot fetch the file even with its id.
    expect(await portalDocumentFile(db, w.tenantId, 'tenant', w.tina, lease)).toBeNull();
    const got = await portalDocumentFile(db, w.tenantId, 'tenant', w.terry, lease);
    expect(got?.bytes.toString('latin1')).toMatch(/^%PDF-/);
    expect((await listDocuments(db, w.tenantId, { propertyId: w.a.propertyId }))).toHaveLength(3);
    expect((await listDocuments(db, w.tenantId, { subjectType: 'lease', subjectId: w.a.leaseId }))[0]).toMatchObject({ subject: expect.stringMatching(/^Lease /), title: 'lease' });
  });

  it('refuses unsafe or mislabelled files, oversize files, and sharing vendor papers', async () => {
    const w = await workspace();
    const subject = { subjectType: 'property' as const, subjectId: w.a.propertyId, kind: 'other' as const };
    await expect(uploadDocument(db, w.tenantId, jordan, subject, { filename: 'x.svg', mime: 'image/svg+xml', bytes: Buffer.from('<svg/>') })).rejects.toThrow(/Upload a PDF/);
    await expect(uploadDocument(db, w.tenantId, jordan, subject, { filename: 'x.pdf', mime: 'application/pdf', bytes: Buffer.from('<html>') })).rejects.toThrow(/does not look like/);
    await setPropertySetting(db, w.tenantId, jordan, P.documentMaxMb.key, 1);
    await expect(uploadDocument(db, w.tenantId, jordan, subject, { filename: 'big.pdf', mime: 'application/pdf', bytes: Buffer.concat([Buffer.from('%PDF-'), Buffer.alloc(1024 * 1024)]) })).rejects.toThrow(/larger than 1 MB/);
    const vendor = await w.person('vince');
    await saveVendor(db, w.tenantId, jordan, { partyId: vendor, trade: 'Plumbing' });
    await expect(uploadDocument(db, w.tenantId, jordan, { subjectType: 'vendor', subjectId: vendor, kind: 'w9', shareOwner: true }, pdf())).rejects.toThrow(/team only/);
    await expect(uploadDocument(db, w.tenantId, jordan, { subjectType: 'vendor', subjectId: w.olive, kind: 'w9' }, pdf())).rejects.toThrow(/Not found/);
  });

  it('removing hides a document everywhere and keeps the record', async () => {
    const w = await workspace();
    const id = await uploadDocument(db, w.tenantId, jordan, { subjectType: 'lease', subjectId: w.a.leaseId, kind: 'notice', shareTenant: true }, pdf());
    await updateDocument(db, w.tenantId, jordan, id, { title: 'Pool rules', kind: 'notice', shareOwner: true, shareTenant: true });
    expect((await portalDocuments(db, w.tenantId, 'owner', w.olive))[0]).toMatchObject({ title: 'Pool rules' });
    await removeDocument(db, w.tenantId, jordan, id);
    expect(await portalDocuments(db, w.tenantId, 'tenant', w.terry)).toHaveLength(0);
    expect(await listDocuments(db, w.tenantId)).toHaveLength(0);
    expect(await staffDocumentFile(db, w.tenantId, id)).toBeNull();
    await expect(updateDocument(db, w.tenantId, jordan, id, { title: 'Back', kind: 'notice', shareOwner: false, shareTenant: false })).rejects.toThrow(/not found/);
    await expect(withTenant(db, w.tenantId, (tx) => tx.execute(sql`delete from property.documents where id = ${id}`))).rejects.toThrow();
    await expect(withTenant(db, w.tenantId, (tx) => tx.execute(sql`update property.documents set removed_at = null, removed_by = null where id = ${id}`))).rejects.toMatchObject({ cause: { message: expect.stringMatching(/DOCUMENT_REMOVED/) } });
  });
});

describe('vendors', () => {
  it('tracks insurance and W-9, blocks jobs and payments by the settings, and alerts once', async () => {
    const w = await workspace();
    const vince = await w.person('vince');
    await saveVendor(db, w.tenantId, jordan, { partyId: vince, trade: 'Plumbing', insuranceExpiresOn: day(10), taxIdLast4: '1234' });
    let [v] = await listVendors(db, w.tenantId);
    expect(v).toMatchObject({ trade: 'Plumbing', insurance: 'expiring', w9Status: 'missing', gets1099: true });
    expect(await runTx(db, w.tenantId, (tx) => vendorBlockTx(tx, vince, 'job'))).toBeNull();
    expect(await runTx(db, w.tenantId, (tx) => vendorBlockTx(tx, vince, 'payment'))).toMatch(/W-9/);
    await saveVendor(db, w.tenantId, jordan, { partyId: vince, trade: 'Plumbing', insuranceExpiresOn: day(-1), w9Status: 'received' });
    [v] = await listVendors(db, w.tenantId);
    expect(v!.insurance).toBe('expired');
    expect(await runTx(db, w.tenantId, (tx) => vendorBlockTx(tx, vince, 'job'))).toMatch(/expired/);
    expect(await runTx(db, w.tenantId, (tx) => vendorBlockTx(tx, vince, 'payment'))).toBeNull();
    await setPropertySetting(db, w.tenantId, jordan, P.vendorInsuranceRequired.key, false);
    expect(await runTx(db, w.tenantId, (tx) => vendorBlockTx(tx, vince, 'job'))).toBeNull();
    expect(await runTx(db, w.tenantId, (tx) => vendorBlockTx(tx, w.olive, 'job'))).toMatch(/not set up/);

    await queueScheduledNotices(db, w.tenantId);
    await queueScheduledNotices(db, w.tenantId);
    const alerts = await withTenant(db, w.tenantId, async (tx) => Array.from(await tx.execute<{ what: string }>(
      sql`select meta->'fields'->>'alert.what' as what from messages where type = 'prop_deadline' and meta->'fields'->>'alert.what' like '%insurance%'`)));
    // One per approver (two), once.
    expect(alerts).toHaveLength(2);
    expect(alerts[0]!.what).toMatch(/expired on/);
  });
});
