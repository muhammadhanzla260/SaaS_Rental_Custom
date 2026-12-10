/**
 * Changing a booking against the real database: re-priced, re-invoiced (credit note + new invoice),
 * books still reconcile; a sold-out class refuses the change and leaves the booking as it was; a preview
 * saves nothing; extras added to a hold survive confirmation; the customer gets a "booking changed" email.
 */
import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { config } from 'dotenv';
import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { can } from '@rental/core';
import { customerSchema } from '@rental/kernel';
import { createDb, listLocations, schema, setupOrganization, withTenant } from '@rental/db';
import { createCustomer, decideApproval, reconcileOrder, relayOutbox } from '@rental/platform';
import { bookingMoney, payBooking } from './billing';
import { applyPreset, createModel, createVehicle, listClasses, listExtras } from './fleet';
import { registerCarMessages } from './messages';
import { completeApprovedChange, modifyReservation } from './modify';
import { carsDashboard } from './dashboard';
import { confirmReservation, holdReservation, SoldOutError } from './reservations';
import { holds, reservations } from './schema';

config({ path: resolve(import.meta.dirname, '../../../../../.env'), quiet: true });
const app = createDb(process.env.DATABASE_URL!, { max: 5 });
const owner = createDb(process.env.DATABASE_URL_OWNER!, { max: 2 });
const db = app.db;
const run = randomUUID().slice(0, 8);
const actor = { type: 'user' as const, userId: `mod-owner-${run}`, role: 'owner' };
const CARS = { verticals: 'cars' as const };
let tenantId = '';
let locationId = '';
let econ = '';
let lux = '';
let customerId = '';
let extraCode = '';

const dubai = (day: number, hh: number) => new Date(Date.UTC(2027, 3, day, hh - 4));
const hold = (day: number, classId = econ, extras: { code: string; quantity: number }[] = []) =>
  holdReservation(db, tenantId, actor, {
    classId, locationId, customerId, pickupAt: dubai(day, 10), returnAt: dubai(day + 3, 10), extras,
    drivers: [{ age: 35, primary: true, resident: true, licenceCountry: 'AE' }], driverNames: ['Sara Nasser'],
  } as never);
const row = (id: string) => withTenant(db, tenantId, async (tx) => (await tx.select().from(reservations).where(eq(reservations.id, id)))[0]!, CARS);
const activeHolds = (id: string) => withTenant(db, tenantId, (tx) => tx.select().from(holds).where(eq(holds.reservationId, id)), CARS).then((h) => h.filter((x) => x.active));

beforeAll(async () => {
  registerCarMessages();
  await owner.db.insert(schema.users).values({ id: actor.userId, name: 'Mod Owner', email: `mod-${run}@example.test` });
  const t = await setupOrganization(db, { userId: actor.userId }, {
    slug: `mod-${run}`, name: 'Mod Cars', country: 'AE',
    location: { name: 'Marina', code: 'MAR', address: { line1: 'Marina Walk', city: 'Dubai', country: 'AE', lat: 25.08, lng: 55.14 } },
  });
  tenantId = t.id;
  locationId = (await listLocations(db, tenantId))[0]!.id;
  await applyPreset(db, tenantId, actor, 'dubai_standard');
  await applyPreset(db, tenantId, actor, 'dubai_luxury');
  const classes = await listClasses(db, tenantId);
  econ = classes.find((c) => c.code === 'ECON')!.id;
  lux = classes.find((c) => c.code === 'LUX')!.id;
  const m1 = await createModel(db, tenantId, actor, { classId: econ, make: 'Nissan', model: 'Sunny' });
  const m2 = await createModel(db, tenantId, actor, { classId: lux, make: 'Land Rover', model: 'Range Rover Sport' });
  for (let i = 1; i <= 3; i++) await createVehicle(db, tenantId, actor, { modelId: m1.id, homeLocationId: locationId, plate: `E ${i}` });
  await createVehicle(db, tenantId, actor, { modelId: m2.id, homeLocationId: locationId, plate: 'L 1' }); // the only luxury car
  extraCode = (await listExtras(db, tenantId)).find((e) => e.active)!.code;
  customerId = (await createCustomer(db, tenantId, actor, customerSchema.parse({ firstName: 'Sara', lastName: 'Nasser', email: `sara-${run}@example.test`, phone: '+971501234511', address: { country: 'AE' } }))).id;
});

afterAll(async () => {
  if (tenantId) {
    await owner.db.execute(sql`delete from audit_log where tenant_id = ${tenantId}::uuid`);
    await owner.db.execute(sql`delete from tenants where id = ${tenantId}::uuid`);
  }
  await owner.db.execute(sql`delete from users where id in (${actor.userId}, ${`mod-mgr-${run}`})`);
  await app.client.end();
  await owner.client.end();
});

describe('change a booking', () => {
  it('two more days on a confirmed, part-paid booking: new invoice, old one credited, books reconcile, email queued', async () => {
    const h = await hold(5);
    await confirmReservation(db, tenantId, actor, h.id);
    await payBooking(db, tenantId, actor, { reservationId: h.id, method: 'cash', amount: 10_000, idempotencyKey: randomUUID() });
    const r = await modifyReservation(db, tenantId, actor, h.id, { returnAt: dubai(10, 10) });
    expect(r.saved).toBe(true);
    expect(r.preview.changes).toEqual(['return time']);
    expect(r.preview.total).toBeGreaterThan(r.preview.previousTotal);
    expect(r.invoiceNumber).toMatch(/^INV-\d{6}$/);
    expect(r.creditNoteNumber).toMatch(/^CN-\d{6}$/);

    const m = await bookingMoney(db, tenantId, h.id);
    expect(m.total).toBe(r.preview.total);
    expect(m.owed).toBe(r.preview.total);
    expect(m.balance).toBe(r.preview.total - 10_000);
    expect(m.reconciled).toBe(true);
    expect(m.documents.filter((d) => d.kind === 'tax_invoice')).toHaveLength(2);
    const rec = await withTenant(db, tenantId, (tx) => reconcileOrder(tx, h.id), CARS);
    expect(rec.balances['receivable:customer']).toBe(r.preview.total - 10_000);

    const after = await row(h.id);
    expect(+after.returnAt).toBe(+dubai(10, 10));
    expect(after.snapshotHash).toBeTruthy();
    expect(await activeHolds(h.id)).toHaveLength(1);

    await relayOutbox(owner.db, db, { tenantId });
    const msgs = await withTenant(db, tenantId, (tx) => tx.select().from(schema.messages).where(eq(schema.messages.orderId, h.id)), { verticals: 'cars' });
    const mod = msgs.find((x) => x.type === 'car_modified');
    expect(mod?.status).toBe('queued');
    expect((mod!.meta as { outcome: string }).outcome).toMatch(/more\)\. Left to pay/);
  });

  it('a sold-out class refuses the change and the booking stays exactly as it was', async () => {
    const taken = await hold(15, lux);
    await confirmReservation(db, tenantId, actor, taken.id).catch(() => {}); // the only luxury car is now held
    const h = await hold(15);
    await confirmReservation(db, tenantId, actor, h.id);
    const before = await row(h.id);
    await expect(modifyReservation(db, tenantId, actor, h.id, { classId: lux })).rejects.toBeInstanceOf(SoldOutError);
    const after = await row(h.id);
    expect(after.classId).toBe(econ);
    expect(after.version).toBe(before.version);
    expect(await activeHolds(h.id)).toHaveLength(1);
  });

  it('a preview prices the change and saves nothing', async () => {
    const h = await hold(20);
    await confirmReservation(db, tenantId, actor, h.id);
    const before = await row(h.id);
    const p = await modifyReservation(db, tenantId, actor, h.id, { returnAt: dubai(25, 10), dryRun: true });
    expect(p.saved).toBe(false);
    expect(p.preview.total).toBeGreaterThan(p.preview.previousTotal);
    const after = await row(h.id);
    expect(after.version).toBe(before.version);
    expect(+after.returnAt).toBe(+before.returnAt);
    expect((await bookingMoney(db, tenantId, h.id)).documents.filter((d) => d.kind === 'tax_invoice')).toHaveLength(1);
  });

  it('extras added to a hold are kept when it is confirmed; nothing changed is refused', async () => {
    const h = await hold(26);
    const r = await modifyReservation(db, tenantId, actor, h.id, { extras: [{ code: extraCode, quantity: 1 }] });
    expect(r.preview.changes).toEqual(['extras']);
    expect(r.invoiceNumber).toBeNull(); // not invoiced while only held
    await confirmReservation(db, tenantId, actor, h.id);
    const m = await bookingMoney(db, tenantId, h.id);
    expect(m.total).toBe(r.preview.total);
    expect(m.documents.find((d) => d.kind === 'tax_invoice')?.gross).toBe(r.preview.total);
    await expect(modifyReservation(db, tenantId, actor, h.id, { extras: [{ code: extraCode, quantity: 1 }] })).rejects.toThrow(/Nothing changed/);
  });

  it('shortening a paid booking leaves the customer in credit, not owing', async () => {
    const h = await hold(1);
    await confirmReservation(db, tenantId, actor, h.id);
    const full = (await bookingMoney(db, tenantId, h.id)).total;
    await payBooking(db, tenantId, actor, { reservationId: h.id, method: 'cash', amount: full, idempotencyKey: randomUUID() });
    const r = await modifyReservation(db, tenantId, actor, h.id, { returnAt: dubai(2, 10) });
    expect(r.preview.total).toBeLessThan(full);
    const m = await bookingMoney(db, tenantId, h.id);
    expect(m.balance).toBe(0);
    expect(m.paid - m.owed).toBe(full - r.preview.total);
    expect(m.reconciled).toBe(true);
  });

  it("Home dashboard: today's pick-ups with what is left to pay, holds and approvals counted", async () => {
    const h = await hold(28);
    await confirmReservation(db, tenantId, actor, h.id);
    await payBooking(db, tenantId, actor, { reservationId: h.id, method: 'cash', amount: 5_000, idempotencyKey: randomUUID() });
    const waiting = await hold(29);
    const d = await carsDashboard(db, tenantId, { timezone: 'Asia/Dubai', currency: 'AED', now: dubai(28, 8) });
    const p = d.pickups.find((x) => x.id === h.id);
    expect(p?.number).toBe(h.number);
    expect(p?.balance).toBe(h.total.amount - 5_000);
    expect(p?.customer).toBe('Sara Nasser');
    expect(d.held).toBeGreaterThanOrEqual(1);
    expect(d.returns.some((x) => x.id === h.id)).toBe(false);
    expect(d.fleet.available).toBe(4);
    const later = await carsDashboard(db, tenantId, { timezone: 'Asia/Dubai', currency: 'AED', now: dubai(31, 8) });
    expect(later.returns.find((x) => x.id === h.id)?.number).toBe(h.number);
    void waiting;
  });

  it('a change a rule sends to a manager: requested, booking unchanged, applied once approved', async () => {
    const managerId = `mod-mgr-${run}`;
    await owner.db.insert(schema.users).values({ id: managerId, name: 'Mod Manager', email: `mod-mgr-${run}@example.test` });
    await owner.db.execute(sql`insert into memberships (tenant_id, user_id, role, status) values (${tenantId}, ${managerId}, 'manager', 'active')`);
    const h = await holdReservation(db, tenantId, actor, {
      classId: econ, locationId, customerId, pickupAt: dubai(22, 10), returnAt: dubai(24, 10),
      drivers: [{ age: 23, primary: true, resident: true, licenceCountry: 'AE' }], driverNames: ['Sara Nasser'],
    } as never);
    const c = await confirmReservation(db, tenantId, actor, h.id);
    expect(c.status).toBe('confirmed');

    // Under 25 into the luxury class: the preview says why it needs a manager.
    const p = await modifyReservation(db, tenantId, actor, h.id, { classId: lux, dryRun: true });
    expect(p.preview.needsApproval?.join(' ')).toMatch(/25|luxury/i);
    const r = await modifyReservation(db, tenantId, actor, h.id, { classId: lux });
    expect(r.saved).toBe(false);
    expect('approvalId' in r && r.approvalId).toBeTruthy();
    expect((await row(h.id)).classId).toBe(econ);
    await expect(modifyReservation(db, tenantId, actor, h.id, { classId: lux })).rejects.toThrow(/already waiting for approval/);
    // A form can never skip the approval.
    const forged = await modifyReservation(db, tenantId, actor, h.id, { classId: lux, dryRun: true, viaApproval: false });
    expect(forged.preview.needsApproval).not.toBeNull();

    // The manager approves; the inbox runs the stored change.
    const ap = await withTenant(db, tenantId, async (tx) => (await tx.select().from(schema.approvals).where(eq(schema.approvals.id, (r as { approvalId: string }).approvalId)))[0]!);
    const done = await decideApproval(db, tenantId, { userId: managerId, role: 'manager', mayDecide: can('manager', 'approvals.decide') }, ap.id, 'approved', 'ok');
    const cmd = done.command as { name: string; payload: { reservationId: string; change: Record<string, unknown> } };
    expect(cmd.name).toBe('cars.ModifyReservation.v1');
    const applied = await completeApprovedChange(db, tenantId, { type: 'user', userId: managerId }, cmd.payload);
    expect(applied.saved).toBe(true);
    expect((await row(h.id)).classId).toBe(lux);
    expect((await bookingMoney(db, tenantId, h.id)).reconciled).toBe(true);
  });
});

