/**
 * Return (C5) against the real database: charges from the hand-over record and the locked terms,
 * invoiced; rental closed; car freed with its new odometer; deposit release moved to the real return;
 * books still reconcile; preview records nothing; a retry does not return twice.
 */
import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { config } from 'dotenv';
import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { addDays, utcToWallTime } from '@rental/core';
import { customerSchema } from '@rental/kernel';
import { createDb, listLocations, schema, setupOrganization, withTenant } from '@rental/db';
import { createCustomer, relayOutbox } from '@rental/platform';
import { bookingMoney, payBooking, payFromDeposit, releaseDeposit, secureDeposit } from './billing';
import { applyPreset, createModel, createVehicle, listClasses } from './fleet';
import { assignVehicle, handOver } from './handover';
import { modifyReservation } from './modify';
import { registerCarMessages } from './messages';
import { returnCar } from './return';
import { confirmReservation, getReservation, holdReservation } from './reservations';
import { holds, vehicles } from './schema';

config({ path: resolve(import.meta.dirname, '../../../../../.env'), quiet: true });
const app = createDb(process.env.DATABASE_URL!, { max: 5 });
const owner = createDb(process.env.DATABASE_URL_OWNER!, { max: 2 });
const db = app.db;
const run = randomUUID().slice(0, 8);
const actor = { type: 'user' as const, userId: `rt-owner-${run}`, role: 'owner' };
const CARS = { verticals: 'cars' as const };
let tenantId = '';
let locationId = '';
let econ = '';
let customerId = '';
const cars: string[] = [];

const dubai = (month: number, day: number, hh = 10) => new Date(Date.UTC(2027, month - 1, day, hh - 4));

/** A booking on rent: confirmed, paid, deposit in cash, handed over (override for the paperwork). */
async function onRent(day: number, car: string, kmOut: number) {
  const h = await holdReservation(db, tenantId, actor, {
    classId: econ, locationId, customerId, pickupAt: dubai(11, day), returnAt: dubai(11, day + 3),
    drivers: [{ age: 35, primary: true, resident: true, licenceCountry: 'AE' }], driverNames: ['Tariq Hamdan'],
  } as never);
  await confirmReservation(db, tenantId, actor, h.id);
  const m = await bookingMoney(db, tenantId, h.id);
  await payBooking(db, tenantId, actor, { reservationId: h.id, method: 'cash', amount: m.balance, idempotencyKey: randomUUID() });
  await secureDeposit(db, tenantId, actor, { reservationId: h.id, method: 'cash', idempotencyKey: randomUUID() });
  await handOver(db, tenantId, actor, { reservationId: h.id, vehicleId: car, odometerKm: kmOut, fuelEighths: 8, override: 'Test: documents checked offline' }, { photos: [] });
  return h;
}

beforeAll(async () => {
  registerCarMessages();
  await owner.db.insert(schema.users).values({ id: actor.userId, name: 'Rt Owner', email: `rt-${run}@example.test` });
  const t = await setupOrganization(db, { userId: actor.userId }, {
    slug: `rt-${run}`, name: 'Rt Cars', country: 'AE',
    location: { name: 'Marina', code: 'MAR', address: { line1: 'Marina Walk', city: 'Dubai', country: 'AE', lat: 25.08, lng: 55.14 } },
  });
  tenantId = t.id;
  locationId = (await listLocations(db, tenantId))[0]!.id;
  await applyPreset(db, tenantId, actor, 'dubai_standard');
  econ = (await listClasses(db, tenantId)).find((c) => c.code === 'ECON')!.id;
  const m = await createModel(db, tenantId, actor, { classId: econ, make: 'Nissan', model: 'Sunny' });
  for (let i = 1; i <= 3; i++) cars.push((await createVehicle(db, tenantId, actor, { modelId: m.id, homeLocationId: locationId, plate: `R ${i}`, odometerKm: 5_000 } as never)).id);
  customerId = (await createCustomer(db, tenantId, actor, customerSchema.parse({ firstName: 'Tariq', lastName: 'Hamdan', email: `tariq-${run}@example.test`, phone: '+971501234555', address: { country: 'AE' } }))).id;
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

describe('return', () => {
  it('extra km, missing fuel and priced damage: invoiced, closed, car freed, deposit release moved, books reconcile', async () => {
    const h = await onRent(1, cars[0]!, 5_000);
    const input = {
      reservationId: h.id, odometerKm: 5_812, fuelEighths: 6,
      damage: [{ zone: 'rear bumper', kind: 'dent', amount: 45_000 }, { zone: 'wheels', kind: 'scuff', amount: 0 }],
    };
    const preview = await returnCar(db, tenantId, actor, { ...input, dryRun: true });
    // 3 days × 250 km = 750 included, 62 km over at the plan's rate; 2/8 fuel at AED 30; dent AED 450.
    const [km, fuel, dent] = preview.settlement!.lines;
    expect(km).toMatchObject({ code: 'EXTRA_KM', quantity: 62 });
    expect(km!.amount).toBe(62 * km!.unit!);
    expect(fuel).toMatchObject({ code: 'FUEL', quantity: 2, amount: 6000 });
    expect(dent).toMatchObject({ code: 'DAMAGE', amount: 45000 });
    expect(preview.settlement!.lines).toHaveLength(3);
    const charges = km!.amount + 6000 + 45000;
    expect((await getReservation(db, tenantId, h.id)).reservation.status).toBe('on_rent'); // preview recorded nothing

    const before = await bookingMoney(db, tenantId, h.id);
    const clientRef = `rt-${randomUUID()}`;
    const r = await returnCar(db, tenantId, actor, { ...input, clientRef });
    expect(r.invoiceNumber).toMatch(/^INV-\d{6}$/);
    expect(r.settlement!.total).toBe(charges);
    const again = await returnCar(db, tenantId, actor, { ...input, clientRef });
    expect(again.repeated).toBe(true);

    const data = await getReservation(db, tenantId, h.id);
    expect(data.reservation.status).toBe('closed');
    const after = await bookingMoney(db, tenantId, h.id);
    expect(after.total).toBe(before.total + charges);
    expect(after.balance).toBe(charges); // the rental was paid; the return charges are owed
    expect(after.reconciled).toBe(true);
    expect(after.documents.filter((d) => d.kind === 'tax_invoice')).toHaveLength(2);

    const [car] = await withTenant(db, tenantId, (tx) => tx.select().from(vehicles).where(eq(vehicles.id, cars[0]!)), CARS);
    expect(car!.odometerKm).toBe(5_812);
    const live = await withTenant(db, tenantId, (tx) => tx.select().from(holds).where(eq(holds.reservationId, h.id)), CARS);
    expect(live.every((x) => !x.active)).toBe(true);
    const dep = after.payments.find((p) => p.purpose === 'deposit');
    // Dubai standard releases deposits 21 days after the real return (not the booked one, next year).
    expect(dep?.releaseAfter).toBe(addDays(utcToWallTime(new Date(), 'Asia/Dubai').date, 21));

    await expect(returnCar(db, tenantId, actor, input)).rejects.toThrow(/Only a car on rent can be returned/);

    // The customer gets the return summary; a review request is planned for the next day.
    await relayOutbox(owner.db, db, { tenantId });
    const msgs = await withTenant(db, tenantId, (tx) => tx.select().from(schema.messages).where(eq(schema.messages.orderId, h.id)), { verticals: 'cars' });
    const ret = msgs.find((m) => m.type === 'car_returned' && m.channel === 'email');
    const f = (ret?.meta as { fields?: Record<string, string> } | undefined)?.fields ?? {};
    expect(ret?.status).toBe('queued');
    expect(f['booking.km_in']).toBe('5,812');
    expect(f['booking.charges']).toMatch(/Extra distance.*Fuel.*Damage/s);
    expect(f['booking.deposit_release']).toBeTruthy();
    const review = msgs.find((m) => m.type === 'car_review' && m.channel === 'email');
    expect(review?.scheduledFor.getTime()).toBeGreaterThan(Date.now());
  });

  it('on time, same fuel, inside the allowance: no charges, no extra invoice', async () => {
    const h = await onRent(10, cars[1]!, 5_000);
    const r = await returnCar(db, tenantId, actor, { reservationId: h.id, odometerKm: 5_300, fuelEighths: 8 });
    expect(r.settlement!.total).toBe(0);
    expect(r.invoiceNumber).toBeNull();
    const m = await bookingMoney(db, tenantId, h.id);
    expect(m.documents.filter((d) => d.kind === 'tax_invoice')).toHaveLength(1);
    expect(m.balance).toBe(0);
  });

  it('refuses a lower odometer than at hand-over', async () => {
    const h = await onRent(20, cars[2]!, 6_000);
    await expect(returnCar(db, tenantId, actor, { reservationId: h.id, odometerKm: 5_999, fuelEighths: 8 })).rejects.toThrow(/lower than at hand-over/);
  });

  it('return charges paid from the deposit: balance cleared, books reconcile, release refunds only the rest', async () => {
    const h = await onRent(14, cars[1]!, 5_400);
    const r = await returnCar(db, tenantId, actor, { reservationId: h.id, odometerKm: 5_700, fuelEighths: 5 }); // 3/8 fuel short
    const charges = r.settlement!.total;
    expect(charges).toBe(9_000);
    const before = await bookingMoney(db, tenantId, h.id);
    const deposit = before.payments.find((p) => p.purpose === 'deposit')!;
    expect(before.balance).toBe(charges);

    const paid = await payFromDeposit(db, tenantId, actor, h.id);
    expect(paid.stillOwed).toBe(0);
    expect(paid.applied[0]!.receipt).toMatch(/^RCT-\d{6}$/);
    const after = await bookingMoney(db, tenantId, h.id);
    expect(after.balance).toBe(0);
    expect(after.deposit.charged).toBe(deposit.captured - charges);
    expect(after.reconciled).toBe(true);
    await expect(payFromDeposit(db, tenantId, actor, h.id)).rejects.toThrow(/Nothing is owed/);

    const released = await releaseDeposit(db, tenantId, actor, deposit.id, randomUUID());
    expect(released.refunded).toBe(deposit.captured - charges);
    const end = await bookingMoney(db, tenantId, h.id);
    expect(end.reconciled).toBe(true);
    expect(end.deposit.charged).toBe(0);
    await relayOutbox(owner.db, db, { tenantId });
    const msgs = await withTenant(db, tenantId, (tx) => tx.select().from(schema.messages).where(eq(schema.messages.orderId, h.id)), { verticals: 'cars' });
    const rel = msgs.find((m) => m.type === 'car_deposit_released' && m.channel === 'email');
    const back = (rel?.meta as { fields?: Record<string, string> } | undefined)?.fields?.['booking.deposit_back'] ?? '';
    expect(back).toMatch(/ready to collect in cash/);
    expect(back).toMatch(/AED\s?90\.00 was used for charges/);
  });

  it('extension while on rent: same car, re-priced and re-invoiced; refused when the car is booked right after', async () => {
    const h = await onRent(26, cars[2]!, 7_000); // 26–29 Nov 2027
    const before = await bookingMoney(db, tenantId, h.id);
    await expect(modifyReservation(db, tenantId, actor, h.id, { classId: econ, pickupAt: dubai(11, 25) })).rejects.toThrow(/only the return time and branch can change/);

    const ext = await modifyReservation(db, tenantId, actor, h.id, { returnAt: dubai(12, 1) }); // two more days
    expect(ext.saved).toBe(true);
    expect(ext.preview.total).toBeGreaterThan(before.total);
    const data = await getReservation(db, tenantId, h.id);
    expect(data.reservation.status).toBe('on_rent');
    expect(data.reservation.vehicleId).toBe(cars[2]);
    expect(+data.reservation.returnAt).toBe(+dubai(12, 1));
    const after = await bookingMoney(db, tenantId, h.id);
    expect(after.reconciled).toBe(true);
    expect(after.balance).toBe(ext.preview.total - before.paid);

    // The return reminder follows the new time (and no pick-up reminder for a car already out).
    await relayOutbox(owner.db, db, { tenantId });
    const live = (await withTenant(db, tenantId, (tx) => tx.select().from(schema.messages).where(eq(schema.messages.orderId, h.id)), { verticals: 'cars' }))
      .filter((m) => m.status === 'queued' && m.channel === 'email' && m.type.endsWith('_reminder'));
    expect(live.map((m) => m.type)).toEqual(['car_return_reminder']);
    expect(live[0]!.scheduledFor.toISOString()).toBe(new Date(dubai(12, 1).getTime() - 3 * 3_600_000).toISOString());

    // Someone else has this car from 3 December: extending past that is refused, the booking unchanged.
    const next = await holdReservation(db, tenantId, actor, {
      classId: econ, locationId, customerId, pickupAt: dubai(12, 3), returnAt: dubai(12, 5),
      drivers: [{ age: 35, primary: true, resident: true, licenceCountry: 'AE' }], driverNames: ['Tariq Hamdan'],
    } as never);
    await confirmReservation(db, tenantId, actor, next.id);
    await assignVehicle(db, tenantId, actor, next.id, cars[2]!);
    await expect(modifyReservation(db, tenantId, actor, h.id, { returnAt: dubai(12, 4) })).rejects.toThrow(/booked by another customer right after/);
    expect(+(await getReservation(db, tenantId, h.id)).reservation.returnAt).toBe(+dubai(12, 1));
  });
});

