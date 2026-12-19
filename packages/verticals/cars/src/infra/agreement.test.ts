/**
 * Rental agreements against the real database: built from the locked terms, signable once confirmed,
 * bound to the text shown, immutable, and needing a new signature after the booking changes.
 */
import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { config } from 'dotenv';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { customerSchema } from '@rental/kernel';
import { createDb, listLocations, schema, setupOrganization, withTenant } from '@rental/db';
import { createCustomer } from '@rental/platform';
import { bookingAgreement, signAgreement } from './agreement';
import { applyPreset, createModel, createVehicle, listClasses } from './fleet';
import { modifyReservation } from './modify';
import { confirmReservation, getReservation, holdReservation } from './reservations';

config({ path: resolve(import.meta.dirname, '../../../../../.env'), quiet: true });
const app = createDb(process.env.DATABASE_URL!, { max: 5 });
const owner = createDb(process.env.DATABASE_URL_OWNER!, { max: 2 });
const db = app.db;
const run = randomUUID().slice(0, 8);
const actor = { type: 'user' as const, userId: `agr-owner-${run}`, role: 'owner' };
let tenantId = '';
let locationId = '';
let econ = '';
let customerId = '';

const dubai = (month: number, day: number, hh = 10) => new Date(Date.UTC(2027, month - 1, day, hh - 4));
// A PNG header and enough bytes to pass the "something was drawn" check.
const SIG = Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), Buffer.alloc(400, 7)]);
const hold = (day: number) =>
  holdReservation(db, tenantId, actor, {
    classId: econ, locationId, customerId, pickupAt: dubai(9, day), returnAt: dubai(9, day + 3),
    drivers: [{ age: 35, primary: true, resident: true, licenceCountry: 'AE' }], driverNames: ['Mona Fares'],
  } as never);

beforeAll(async () => {
  await owner.db.insert(schema.users).values({ id: actor.userId, name: 'Agr Owner', email: `agr-${run}@example.test` });
  const t = await setupOrganization(db, { userId: actor.userId }, {
    slug: `agr-${run}`, name: 'Agr Cars', country: 'AE',
    location: { name: 'Marina', code: 'MAR', address: { line1: 'Marina Walk', city: 'Dubai', country: 'AE', lat: 25.08, lng: 55.14 } },
  });
  tenantId = t.id;
  locationId = (await listLocations(db, tenantId))[0]!.id;
  await applyPreset(db, tenantId, actor, 'dubai_standard');
  econ = (await listClasses(db, tenantId)).find((c) => c.code === 'ECON')!.id;
  const m = await createModel(db, tenantId, actor, { classId: econ, make: 'Nissan', model: 'Sunny' });
  for (let i = 1; i <= 3; i++) await createVehicle(db, tenantId, actor, { modelId: m.id, homeLocationId: locationId, plate: `A ${i}` });
  customerId = (await createCustomer(db, tenantId, actor, customerSchema.parse({ firstName: 'Mona', lastName: 'Fares', email: `mona-${run}@example.test`, phone: '+971501234533', address: { country: 'AE' } }))).id;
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

describe('rental agreement', () => {
  it('a held booking cannot be signed', async () => {
    const h = await hold(1);
    const a = await bookingAgreement(db, tenantId, h.id);
    expect(a.signable).toBe(false);
    await expect(signAgreement(db, tenantId, actor, { reservationId: h.id, signerName: 'Mona Fares', signature: SIG, shownHash: a.rendered.hash, method: 'counter' })).rejects.toThrow(/once the booking is confirmed/);
  });

  it('confirmed: the text carries the booking and its terms; signing binds to the text shown; signed once', async () => {
    const h = await hold(5);
    await confirmReservation(db, tenantId, actor, h.id);
    const a = await bookingAgreement(db, tenantId, h.id);
    expect(a.signable).toBe(true);
    expect(a.signed).toBeNull();
    const text = a.rendered.text;
    expect(text).toContain(h.number);
    expect(text).toContain('Mona Fares');
    expect(text).toMatch(/عقد تأجير سيارة/);
    expect(text).toMatch(/deposit of AED\s?1,000\.00/i);
    expect(text).toMatch(/250 km a day/);
    expect(text).toMatch(/Terms fingerprint: [0-9a-f]{64}/);
    expect(text).not.toMatch(/admin fee of AED\s?0\.00 per fine/);

    await expect(signAgreement(db, tenantId, actor, { reservationId: h.id, signerName: 'Mona Fares', signature: SIG, shownHash: 'f'.repeat(64), method: 'counter' })).rejects.toThrow(/changed since it was opened/);
    await expect(signAgreement(db, tenantId, actor, { reservationId: h.id, signerName: 'Mona Fares', signature: Buffer.from('not a png'), shownHash: a.rendered.hash, method: 'counter' })).rejects.toThrow(/Draw the signature/);
    const s = await signAgreement(db, tenantId, actor, { reservationId: h.id, signerName: 'Mona Fares', signature: SIG, shownHash: a.rendered.hash, method: 'counter', ip: '10.0.0.1' });
    expect(s.version).toBe(1);
    const again = await signAgreement(db, tenantId, actor, { reservationId: h.id, signerName: 'Mona Fares', signature: SIG, shownHash: a.rendered.hash, method: 'counter' });
    expect(again.id).toBe(s.id);
    const r = await getReservation(db, tenantId, h.id);
    expect(r.checklist.find((i) => /Agreement signed/.test(i.label))?.done).toBe(true);

    // Never edited, even by mistake.
    const err = await withTenant(db, tenantId, (tx) => tx.execute(sql`update cars.agreements set signer_name = 'x' where id = ${s.id}::uuid`), { verticals: 'cars' }).then(() => '', (e: { cause?: { message?: string } }) => e.cause?.message ?? '');
    expect(err).toMatch(/permission denied/);
    const own = await owner.db.execute(sql`delete from cars.agreements where id = ${s.id}::uuid`).then(() => '', (e: { cause?: { message?: string } }) => e.cause?.message ?? '');
    expect(own).toMatch(/cannot be changed/);
  });

  it('after the booking changes, the old signature no longer counts; signing again makes version 2', async () => {
    const h = await hold(12);
    await confirmReservation(db, tenantId, actor, h.id);
    const a = await bookingAgreement(db, tenantId, h.id);
    await signAgreement(db, tenantId, actor, { reservationId: h.id, signerName: 'Mona Fares', signature: SIG, shownHash: a.rendered.hash, method: 'counter' });
    await modifyReservation(db, tenantId, actor, h.id, { returnAt: dubai(9, 18) });
    const b = await bookingAgreement(db, tenantId, h.id);
    expect(b.signed).toBeNull();
    expect(b.previous?.version).toBe(1);
    expect((await getReservation(db, tenantId, h.id)).checklist.find((i) => /Agreement signed/.test(i.label))?.done).toBe(false);
    const s2 = await signAgreement(db, tenantId, actor, { reservationId: h.id, signerName: 'Mona Fares', signature: SIG, shownHash: b.rendered.hash, method: 'link' });
    expect(s2.version).toBe(2);
  });
});
