/**
 * Hand-over (C5) against the real database: car choice, the hand-over gate (and a recorded manager
 * override), the inspection as evidence, the rental going on, and safe retries.
 */
import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { config } from 'dotenv';
import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { customerSchema } from '@rental/kernel';
import { createDb, listLocations, schema, setupOrganization, withTenant } from '@rental/db';
import { createCustomer, relayOutbox } from '@rental/platform';
import { bookingAgreement, signAgreement } from './agreement';
import { payBooking, secureDeposit, bookingMoney } from './billing';
import { applyPreset, createModel, createVehicle, listClasses } from './fleet';
import { assignVehicle, bookingInspections, carsForBooking, handOver } from './handover';
import { addDriverDocument } from './kyc';
import { registerCarMessages } from './messages';
import { confirmReservation, getReservation, holdReservation } from './reservations';
import { vehicles } from './schema';

config({ path: resolve(import.meta.dirname, '../../../../../.env'), quiet: true });
const app = createDb(process.env.DATABASE_URL!, { max: 5 });
const owner = createDb(process.env.DATABASE_URL_OWNER!, { max: 2 });
const db = app.db;
const run = randomUUID().slice(0, 8);
const actor = { type: 'user' as const, userId: `ho-owner-${run}`, role: 'owner' };
const CARS = { verticals: 'cars' as const };
const PNG = { bytes: Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d4944415478da63f8ffff3f0005fe02fea7d6a4a00000000049454e44ae426082', 'hex'), mime: 'image/png', filename: 'front.png' };
const SIG = Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), Buffer.alloc(400, 7)]);
let tenantId = '';
let locationId = '';
let econ = '';
let customerId = '';
const cars: string[] = [];

const dubai = (month: number, day: number, hh = 10) => new Date(Date.UTC(2027, month - 1, day, hh - 4));
const hold = (day: number, soon = false) =>
  holdReservation(db, tenantId, actor, {
    classId: econ, locationId, customerId,
    // `soon`: pick-up in 2 hours, so the hand-over is on time (an early one needs a manager's reason).
    pickupAt: soon ? new Date(Date.now() + 2 * 3_600_000) : dubai(10, day), returnAt: soon ? new Date(Date.now() + 74 * 3_600_000) : dubai(10, day + 3),
    drivers: [{ age: 35, primary: true, resident: true, licenceCountry: 'AE' }], driverNames: ['Noor Aziz'],
  } as never);

/** Everything the hand-over gate asks for: documents, signature, payment, deposit. */
async function makeReady(id: string) {
  const a = await bookingAgreement(db, tenantId, id);
  await signAgreement(db, tenantId, actor, { reservationId: id, signerName: 'Noor Aziz', signature: SIG, shownHash: a.rendered.hash, method: 'counter' });
  const m = await bookingMoney(db, tenantId, id);
  if (m.balance) await payBooking(db, tenantId, actor, { reservationId: id, method: 'cash', amount: m.balance, idempotencyKey: randomUUID() });
  if (!m.deposit.secured) await secureDeposit(db, tenantId, actor, { reservationId: id, method: 'cash', idempotencyKey: randomUUID() });
}

beforeAll(async () => {
  registerCarMessages();
  await owner.db.insert(schema.users).values({ id: actor.userId, name: 'Ho Owner', email: `ho-${run}@example.test` });
  const t = await setupOrganization(db, { userId: actor.userId }, {
    slug: `ho-${run}`, name: 'Ho Cars', country: 'AE',
    location: { name: 'Marina', code: 'MAR', address: { line1: 'Marina Walk', city: 'Dubai', country: 'AE', lat: 25.08, lng: 55.14 } },
  });
  tenantId = t.id;
  locationId = (await listLocations(db, tenantId))[0]!.id;
  await applyPreset(db, tenantId, actor, 'dubai_standard');
  econ = (await listClasses(db, tenantId)).find((c) => c.code === 'ECON')!.id;
  const m = await createModel(db, tenantId, actor, { classId: econ, make: 'Nissan', model: 'Sunny' });
  for (let i = 1; i <= 3; i++) cars.push((await createVehicle(db, tenantId, actor, { modelId: m.id, homeLocationId: locationId, plate: `H ${i}`, odometerKm: 10_000 * i } as never)).id);
  customerId = (await createCustomer(db, tenantId, actor, customerSchema.parse({ firstName: 'Noor', lastName: 'Aziz', email: `noor-${run}@example.test`, phone: '+971501234544', address: { country: 'AE' } }))).id;
  await addDriverDocument(db, tenantId, actor, { customerId, kind: 'emirates_id', number: '784-1985-1112223-4', expiresOn: '2030-01-01', verifiedNow: true });
  await addDriverDocument(db, tenantId, actor, { customerId, kind: 'uae_licence', number: 'DL 9988', expiresOn: '2031-01-01', verifiedNow: true });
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

describe('hand-over', () => {
  it('lists the class cars; the same car cannot go to two bookings for overlapping dates', async () => {
    const a = await hold(1);
    await confirmReservation(db, tenantId, actor, a.id);
    const b = await hold(2);
    await confirmReservation(db, tenantId, actor, b.id);
    const list = await carsForBooking(db, tenantId, a.id);
    expect(list.map((c) => c.plate).sort()).toEqual(['H 1', 'H 2', 'H 3']);
    await assignVehicle(db, tenantId, actor, a.id, cars[0]!);
    await expect(assignVehicle(db, tenantId, actor, b.id, cars[0]!)).rejects.toThrow(/already booked for these dates/);
    expect((await carsForBooking(db, tenantId, b.id)).find((c) => c.id === cars[0])?.taken).toBe(true);
    expect((await getReservation(db, tenantId, a.id)).checklist.find((i) => i.key === 'vehicle')?.done).toBe(true);
  });

  it('a booking that is not ready is refused with what is missing; a manager override is recorded', async () => {
    const h = await hold(10);
    await confirmReservation(db, tenantId, actor, h.id);
    const input = { reservationId: h.id, vehicleId: cars[1]!, odometerKm: 20_100, fuelEighths: 8 };
    await expect(handOver(db, tenantId, actor, input, { photos: [] })).rejects.toThrow(/Not ready for hand-over: .*Paid in full.*Agreement signed.*Deposit secured/);
    const r = await handOver(db, tenantId, actor, { ...input, override: 'Corporate account, invoiced monthly' }, { photos: [] });
    expect(r.inspection.overrideReason).toBe('Corporate account, invoiced monthly');
    expect((await getReservation(db, tenantId, h.id)).reservation.status).toBe('on_rent');
  });

  it('months before the booked pick-up, a hand-over needs a manager reason (QA AM-15)', async () => {
    const h = await hold(24);
    await confirmReservation(db, tenantId, actor, h.id);
    await makeReady(h.id);
    const input = { reservationId: h.id, vehicleId: cars[1]!, odometerKm: 40_000, fuelEighths: 8 };
    await expect(handOver(db, tenantId, actor, input, { photos: [{ angle: 'front', file: PNG }] })).rejects.toThrow(/pick-up time/);
    const r = await handOver(db, tenantId, actor, { ...input, override: 'Customer collecting early, approved by manager' }, { photos: [{ angle: 'front', file: PNG }] });
    expect(r.inspection.overrideReason).toMatch(/collecting early/);
  });

  it('ready: inspection with photos and damage, odometer updated, on rent; a retry does not hand over twice', async () => {
    const h = await hold(20, true);
    await confirmReservation(db, tenantId, actor, h.id);
    await makeReady(h.id);
    const clientRef = `ho-${randomUUID()}`;
    const input = { reservationId: h.id, vehicleId: cars[2]!, odometerKm: 30_250, fuelEighths: 6, clientRef, damage: [{ zone: 'rear bumper', kind: 'scratch', note: 'small, 3 cm', photoIndex: 0 }] };
    await expect(handOver(db, tenantId, actor, { ...input, odometerKm: 29_000 }, { photos: [] })).rejects.toThrow(/less than the car's last reading/);
    const r = await handOver(db, tenantId, actor, input, { photos: [{ angle: 'front', file: PNG }, { angle: 'back', file: PNG }], damagePhotos: [PNG] });
    expect(r.repeated).toBe(false);
    expect(r.inspection.photos.map((p) => p.angle)).toEqual(['front', 'back']);
    expect(r.inspection.damage[0]).toMatchObject({ zone: 'rear bumper', kind: 'scratch', isNew: false });
    expect(r.inspection.damage[0]!.fileId).toBeTruthy();
    expect(r.inspection.overrideReason).toBeNull();
    const again = await handOver(db, tenantId, actor, input, { photos: [{ angle: 'front', file: PNG }] });
    expect(again.repeated).toBe(true);
    expect(again.inspection.id).toBe(r.inspection.id);
    expect(await bookingInspections(db, tenantId, h.id)).toHaveLength(1);
    const [car] = await withTenant(db, tenantId, (tx) => tx.select().from(vehicles).where(eq(vehicles.id, cars[2]!)), CARS);
    expect(car!.odometerKm).toBe(30_250);
    expect((await getReservation(db, tenantId, h.id)).reservation.status).toBe('on_rent');
    await expect(handOver(db, tenantId, actor, { ...input, clientRef: undefined }, { photos: [] })).rejects.toThrow(/on rent booking cannot be handed over/);

    // The customer is told what was recorded at hand-over.
    await relayOutbox(owner.db, db, { tenantId });
    const msgs = await withTenant(db, tenantId, (tx) => tx.select().from(schema.messages).where(eq(schema.messages.orderId, h.id)), { verticals: 'cars' });
    const ho = msgs.find((m) => m.type === 'car_handed_over' && m.channel === 'email');
    const f = (ho?.meta as { fields?: Record<string, string> } | undefined)?.fields ?? {};
    expect(ho?.status).toBe('queued');
    expect(f['booking.vehicle']).toMatch(/Nissan Sunny · H 3/);
    expect(f['booking.km_out']).toBe('30,250');
    expect(f['booking.fuel_out']).toBe('3/4');
    expect(f['booking.damage_out']).toBe('rear bumper scratch');
    expect(f['booking.km_included']).toBe('250 km a day');

    const err = await owner.db.execute(sql`update cars.inspections set odometer_km = 1 where id = ${r.inspection.id}::uuid`).then(() => '', (e: { cause?: { message?: string } }) => e.cause?.message ?? '');
    expect(err).toMatch(/evidence and cannot be changed/);
  });
});
