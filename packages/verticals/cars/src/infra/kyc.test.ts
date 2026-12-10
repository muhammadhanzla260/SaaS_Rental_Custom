/**
 * Driver documents (C4) against the real database: requirements come from the rules, are met only by
 * verified documents valid through the return date, documents are reused on the customer's next
 * booking, numbers are encrypted, every photo view and number reveal is logged.
 */
import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { config } from 'dotenv';
import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { customerSchema } from '@rental/kernel';
import { createDb, listLocations, schema, setupOrganization, withTenant } from '@rental/db';
import { createCustomer } from '@rental/platform';
import { applyPreset, createModel, createVehicle, listClasses } from './fleet';
import { addDriverDocument, bookingKyc, decideDriverDocument, openDocumentFile, revealDocumentNumber, safeFileName, sniffMime } from './kyc';
import { getReservation, holdReservation } from './reservations';
import { driverDocuments } from './schema';

config({ path: resolve(import.meta.dirname, '../../../../../.env'), quiet: true });
const app = createDb(process.env.DATABASE_URL!, { max: 5 });
const owner = createDb(process.env.DATABASE_URL_OWNER!, { max: 2 });
const db = app.db;
const run = randomUUID().slice(0, 8);
const actor = { type: 'user' as const, userId: `kyc-owner-${run}`, role: 'owner' };
const CARS = { verticals: 'cars' as const };
let tenantId = '';
let locationId = '';
let econ = '';
let customerId = '';

const dubai = (month: number, day: number, hh = 10) => new Date(Date.UTC(2027, month - 1, day, hh - 4));
const PNG = { bytes: Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d4944415478da63f8ffff3f0005fe02fea7d6a4a00000000049454e44ae426082', 'hex'), mime: 'image/png', filename: 'eid-front.png' };
const resident = { age: 35, primary: true, resident: true, licenceCountry: 'AE' };
const hold = (month: number, day: number, drivers = [resident], names = ['Huda Saleh']) =>
  holdReservation(db, tenantId, actor, { classId: econ, locationId, customerId, pickupAt: dubai(month, day), returnAt: dubai(month, day + 3), drivers, driverNames: names } as never);
const stateOf = async (id: string, idx = 0) => Object.fromEntries((await bookingKyc(db, tenantId, id))[idx]!.requirements.map((q) => [q.key, q.state]));

beforeAll(async () => {
  await owner.db.insert(schema.users).values({ id: actor.userId, name: 'Kyc Owner', email: `kyc-${run}@example.test` });
  const t = await setupOrganization(db, { userId: actor.userId }, {
    slug: `kyc-${run}`, name: 'Kyc Cars', country: 'AE',
    location: { name: 'Marina', code: 'MAR', address: { line1: 'Marina Walk', city: 'Dubai', country: 'AE', lat: 25.08, lng: 55.14 } },
  });
  tenantId = t.id;
  locationId = (await listLocations(db, tenantId))[0]!.id;
  await applyPreset(db, tenantId, actor, 'dubai_standard');
  econ = (await listClasses(db, tenantId)).find((c) => c.code === 'ECON')!.id;
  const m = await createModel(db, tenantId, actor, { classId: econ, make: 'Nissan', model: 'Sunny' });
  for (let i = 1; i <= 4; i++) await createVehicle(db, tenantId, actor, { modelId: m.id, homeLocationId: locationId, plate: `K ${i}` });
  customerId = (await createCustomer(db, tenantId, actor, customerSchema.parse({ firstName: 'Huda', lastName: 'Saleh', email: `huda-${run}@example.test`, phone: '+971501234522', address: { country: 'AE' } }))).id;
});

afterAll(async () => {
  if (tenantId) {
    await owner.db.execute(sql`delete from audit_log where tenant_id = ${tenantId}::uuid`);
    await owner.db.execute(sql`delete from tenants where id = ${tenantId}::uuid`);
  }
  await owner.db.execute(sql`delete from users where id = ${actor.userId}`);
  await app.client.end();
  await owner.client.end();
});

describe('driver documents', () => {
  it('a resident needs Emirates ID and UAE licence; pending, verified and expiring are told apart', async () => {
    const h = await hold(6, 10);
    expect(await stateOf(h.id)).toEqual({ emirates_id: 'missing', uae_licence: 'missing' });

    const eid = await addDriverDocument(db, tenantId, actor, { customerId, kind: 'emirates_id', number: '784-1990-1234567-1', expiresOn: '2029-01-01', dateOfBirth: '1990-03-01', fullName: 'Huda Saleh' }, { front: PNG, back: PNG });
    expect((await stateOf(h.id)).emirates_id).toBe('pending');
    await decideDriverDocument(db, tenantId, actor, eid.id, 'verified');
    expect((await stateOf(h.id)).emirates_id).toBe('verified');

    // A licence that runs out on the second day of the rental does not count.
    await addDriverDocument(db, tenantId, actor, { customerId, kind: 'uae_licence', number: 'DL 556677', expiresOn: '2027-06-11', verifiedNow: true });
    expect((await stateOf(h.id)).uae_licence).toBe('expires_during');
    let r = await getReservation(db, tenantId, h.id);
    expect(r.checklist.find((i) => i.key === 'drivers_verified' || /verified/i.test(i.label))?.done).toBe(false);

    // The renewed licence replaces it: now everything is met and the driver is verified.
    await addDriverDocument(db, tenantId, actor, { customerId, kind: 'uae_licence', number: 'DL 556677', expiresOn: '2031-06-11', verifiedNow: true });
    expect(await stateOf(h.id)).toEqual({ emirates_id: 'verified', uae_licence: 'verified' });
    r = await getReservation(db, tenantId, h.id);
    expect(r.drivers[0]!.verified).toBe(true);
    expect(r.checklist.filter((i) => /Emirates ID|UAE driving licence/.test(i.label)).every((i) => i.done)).toBe(true);
    const all = await withTenant(db, tenantId, (tx) => tx.select().from(driverDocuments).where(eq(driverDocuments.customerId, customerId)), CARS);
    expect(all.filter((d) => d.kind === 'uae_licence')).toHaveLength(2);
    expect(all.filter((d) => d.kind === 'uae_licence' && !d.supersededAt)).toHaveLength(1);
  });

  it("the customer's next booking reuses verified documents", async () => {
    const h = await hold(7, 1);
    expect(await stateOf(h.id)).toEqual({ emirates_id: 'verified', uae_licence: 'verified' });
    expect((await getReservation(db, tenantId, h.id)).drivers[0]!.verified).toBe(true);
  });

  it('numbers are encrypted; revealing one and opening a photo are logged', async () => {
    const [d] = await withTenant(db, tenantId, (tx) => tx.select().from(driverDocuments).where(eq(driverDocuments.kind, 'emirates_id')), CARS);
    expect(d!.numberLast4).toBe('5671');
    expect(d!.numberEnc).not.toContain('1234567');
    expect(await revealDocumentNumber(db, tenantId, actor, d!.id)).toBe('784-1990-1234567-1');
    const f = await openDocumentFile(db, tenantId, actor, d!.id, 'front');
    expect(f?.mime).toBe('image/png');
    expect(f?.bytes.equals(PNG.bytes)).toBe(true);
    const log = await owner.db.execute(sql`select action from audit_log where tenant_id = ${tenantId}::uuid and entity_id = ${d!.id}::uuid`);
    const actions = (log as unknown as { action: string }[]).map((x) => x.action);
    expect(actions).toEqual(expect.arrayContaining(['kyc.document_added', 'kyc.document_verified', 'kyc.number_revealed', 'kyc.document_viewed']));
  });

  it('a rejection needs a reason; a wrong file type and an expired document are refused', async () => {
    const h = await hold(8, 1, [resident, { age: 29, primary: false, resident: false, licenceCountry: 'IN' }], ['Huda Saleh', 'Ravi Kumar']);
    const kyc = await bookingKyc(db, tenantId, h.id);
    const ravi = kyc[1]!;
    expect(ravi.customerId).toBeNull();
    expect(ravi.requirements.map((q) => q.key)).toEqual(expect.arrayContaining(['passport']));
    const pass = await addDriverDocument(db, tenantId, actor, { reservationDriverId: ravi.driverId, kind: 'passport', number: 'Z1234567', expiresOn: '2030-01-01', dateOfBirth: '1990-01-01', fullName: 'Someone Else' });
    await expect(decideDriverDocument(db, tenantId, actor, pass.id, 'rejected')).rejects.toThrow(/Say why/);
    await decideDriverDocument(db, tenantId, actor, pass.id, 'rejected', 'Photo is blurred');
    expect((await stateOf(h.id, 1)).passport).toBe('rejected');
    const after = (await bookingKyc(db, tenantId, h.id))[1]!;
    expect(after.warnings.join(' ')).toMatch(/says 37 years old; the booking says 29/);
    expect(after.warnings.join(' ')).toMatch(/does not match the driver/);
    await expect(addDriverDocument(db, tenantId, actor, { reservationDriverId: ravi.driverId, kind: 'passport', number: 'Z1', expiresOn: '2030-01-01' }, { front: { ...PNG, mime: 'text/html' } })).rejects.toThrow();
    await expect(addDriverDocument(db, tenantId, actor, { reservationDriverId: ravi.driverId, kind: 'passport', number: 'Z1234567', expiresOn: '2020-01-01', verifiedNow: true })).rejects.toThrow(/expired/);
  });
});

describe('uploads are what they claim (QA JG-13)', () => {
  it('reads the real type from the bytes, refuses HTML called a PNG, and stores a safe name', async () => {
    expect(sniffMime(PNG.bytes)).toBe('image/png');
    expect(sniffMime(Buffer.from('%PDF-1.7 ...'))).toBe('application/pdf');
    expect(sniffMime(Buffer.from('<html><script>alert(1)</script>'))).toBeNull();
    expect(safeFileName('../../x.html', 'image/png')).toBe('x.png');
    expect(safeFileName('C:\\fakepath\\my id (1).jpeg', 'image/jpeg')).toBe('my id 1.jpg');
    const fake = { bytes: Buffer.from('<html>hi</html>'), mime: 'image/png', filename: 'evil.png' };
    await expect(addDriverDocument(db, tenantId, actor, { customerId, kind: 'passport', number: 'P123456', expiresOn: '2030-01-01' }, { front: fake })).rejects.toThrow(/upload a photo/);
  });

  it('a customer on the booking link cannot replace a document the office verified', async () => {
    await addDriverDocument(db, tenantId, actor, { customerId, kind: 'passport', number: 'P7654321', expiresOn: '2031-01-01', verifiedNow: true });
    await expect(addDriverDocument(db, tenantId, actor, { customerId, kind: 'passport', number: 'P0000000', expiresOn: '2031-01-01', source: 'link' }, { front: PNG })).rejects.toThrow(/already checked/);
  });
});
