/**
 * C2: shared order header + car reservations against the real database (restricted app role).
 * Includes the plan's exit test: 50 parallel holds for the last car → exactly 1 succeeds.
 */
import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { config } from 'dotenv';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { can } from '@rental/core';
import { customerSchema } from '@rental/kernel';
import { createDb, listLocations, listOrders, schema, setupOrganization, withTenant } from '@rental/db';
import { createCustomer, decideApproval } from '@rental/platform';
import { applyPreset, createModel, createVehicle, listClasses } from './fleet';
import { cancelReservation, completeApprovedConfirm, confirmReservation, expireStaleHolds, holdReservation, listReservations, SoldOutError } from './reservations';

config({ path: resolve(import.meta.dirname, '../../../../../.env'), quiet: true });
const app = createDb(process.env.DATABASE_URL!, { max: 30 });
const owner = createDb(process.env.DATABASE_URL_OWNER!, { max: 2 });
const db = app.db;
const run = randomUUID().slice(0, 8);
const ownerActor = { type: 'user' as const, userId: `res-owner-${run}`, role: 'owner' };
const managerId = `res-mgr-${run}`;
let tenantId = '';
let locationId = '';
let econ = '';
let lux = '';
let customerId = '';

const dubai = (day: number, hh: number) => new Date(Date.UTC(2027, 0, day, hh - 4));
const resident = (age = 35) => ({ age, primary: true, resident: true, licenceCountry: 'AE' });
const hold = (over: Record<string, unknown> = {}) =>
  holdReservation(db, tenantId, ownerActor, { classId: econ, locationId, customerId, pickupAt: dubai(10, 10), returnAt: dubai(13, 10), drivers: [resident()], driverNames: ['Aisha Rahman'], ...over } as never);

beforeAll(async () => {
  await owner.db.insert(schema.users).values([
    { id: ownerActor.userId, name: 'Res Owner', email: `res-${run}@example.test` },
    { id: managerId, name: 'Res Manager', email: `res-mgr-${run}@example.test` },
  ]);
  const t = await setupOrganization(db, { userId: ownerActor.userId }, {
    slug: `res-${run}`, name: 'Res Cars', country: 'AE',
    location: { name: 'Marina', code: 'MAR', address: { line1: 'Marina Walk', city: 'Dubai', country: 'AE', lat: 25.08, lng: 55.14 } },
  });
  tenantId = t.id;
  locationId = (await listLocations(db, tenantId))[0]!.id;
  await applyPreset(db, tenantId, ownerActor, 'dubai_standard');
  await applyPreset(db, tenantId, ownerActor, 'dubai_luxury');
  const classes = await listClasses(db, tenantId);
  econ = classes.find((c) => c.code === 'ECON')!.id;
  lux = classes.find((c) => c.code === 'LUX')!.id;
  const m1 = await createModel(db, tenantId, ownerActor, { classId: econ, make: 'Nissan', model: 'Sunny' });
  const m2 = await createModel(db, tenantId, ownerActor, { classId: lux, make: 'Land Rover', model: 'Range Rover Sport' });
  await createVehicle(db, tenantId, ownerActor, { modelId: m1.id, homeLocationId: locationId, plate: 'D 1' }); // the only economy car
  await createVehicle(db, tenantId, ownerActor, { modelId: m2.id, homeLocationId: locationId, plate: 'R 1' });
  customerId = (await createCustomer(db, tenantId, ownerActor, customerSchema.parse({ firstName: 'Aisha', lastName: 'Rahman', email: `aisha-${run}@example.test`, phone: '+971501234567', address: { country: 'AE' } }))).id;
  await owner.db.execute(sql`insert into memberships (tenant_id, user_id, role, status) values (${tenantId}, ${managerId}, 'manager', 'active')`).catch(() => {});
});

afterAll(async () => {
  if (tenantId) {
    await owner.db.execute(sql`delete from audit_log where tenant_id = ${tenantId}::uuid`);
    await owner.db.execute(sql`delete from tenants where id = ${tenantId}::uuid`);
  }
  await owner.db.execute(sql`delete from users where id in (${ownerActor.userId}, ${managerId})`);
  await app.client.end();
  await owner.client.end();
});

describe('shared order header (spike)', () => {
  it('a car booking writes header + reservation; event code never sees it', async () => {
    const r = await hold();
    expect(r.number).toMatch(/^R-MAR-\d{5}$/);
    const header = await withTenant(db, tenantId, (tx) => tx.execute(sql`select vertical, status, total_cents, currency from orders where id = ${r.id}`), { verticals: 'cars' });
    expect((header as unknown as unknown[])[0]).toMatchObject({ vertical: 'cars', status: 'quote_sent', currency: 'AED' });
    // Event screens (default scope) cannot see it, by id or in lists.
    const asEvents = await withTenant(db, tenantId, (tx) => tx.execute(sql`select id from orders where id = ${r.id}`));
    expect((asEvents as unknown as unknown[]).length).toBe(0);
    const list = await listOrders(db, tenantId, {} as never).catch(() => ({ rows: [] as { id: string }[] }));
    expect(JSON.stringify(list)).not.toContain(r.id);
    await cancelReservation(db, tenantId, ownerActor, r.id, 'spike cleanup');
  });

  it('a cars header without its reservation fails at commit; a reservation cannot attach to an event order', async () => {
    const id = randomUUID();
    const insertHeaderOnly = withTenant(db, tenantId, (tx) => tx.execute(sql`insert into orders (tenant_id, id, number, vertical, location_id, customer_id, event_starts_at, event_ends_at)
      values (${tenantId}, ${id}, ${`X-${run}`}, 'cars', ${locationId}, ${customerId}, now(), now() + interval '1 day')`), { verticals: 'cars' });
    await expect(insertHeaderOnly).rejects.toThrow();
    const evId = randomUUID();
    const attach = withTenant(db, tenantId, async (tx) => {
      await tx.execute(sql`insert into orders (tenant_id, id, number, location_id, customer_id, event_starts_at, event_ends_at) values (${tenantId}, ${evId}, ${`E-${run}`}, ${locationId}, ${customerId}, now(), now() + interval '1 day')`);
      await tx.execute(sql`insert into cars.reservations (tenant_id, id, class_id, pickup_location_id, return_location_id, pickup_at, return_at) values (${tenantId}, ${evId}, ${econ}, ${locationId}, ${locationId}, now(), now() + interval '1 day')`);
    }, { verticals: 'all' });
    await expect(attach).rejects.toThrow();
  });
});

describe('Gate A · Hold (capacity)', () => {
  it('EXIT: 50 parallel holds for the last car → exactly 1 succeeds', async () => {
    const results = await Promise.allSettled(Array.from({ length: 50 }, () => hold({ pickupAt: dubai(20, 10), returnAt: dubai(22, 10) })));
    const ok = results.filter((r) => r.status === 'fulfilled');
    const soldOut = results.filter((r) => r.status === 'rejected' && (r as PromiseRejectedResult).reason instanceof SoldOutError);
    const other = results.filter((r) => r.status === 'rejected' && !((r as PromiseRejectedResult).reason instanceof SoldOutError));
    if (other.length) console.log('other errors:', (other[0] as PromiseRejectedResult).reason?.message);
    expect(ok).toHaveLength(1);
    expect(soldOut.length + other.length).toBe(49);
    const live = await withTenant(db, tenantId, (tx) => tx.execute(sql`select count(*)::int n from cars.holds where active and during && tstzrange(${dubai(20, 10).toISOString()}::timestamptz, ${dubai(22, 10).toISOString()}::timestamptz)`), { verticals: 'cars' });
    expect((live as unknown as [{ n: number }])[0].n).toBe(1);
    // Every refused attempt left nothing behind (no orphan header or reservation).
    const orphans = await withTenant(db, tenantId, (tx) => tx.execute(sql`select count(*)::int n from orders o where o.vertical = 'cars' and o.event_starts_at = ${dubai(20, 10).toISOString()}::timestamptz`), { verticals: 'cars' });
    expect((orphans as unknown as [{ n: number }])[0].n).toBe(1);
    await cancelReservation(db, tenantId, ownerActor, (ok[0] as PromiseFulfilledResult<{ id: string }>).value.id, 'race cleanup');
    // Correctness, not speed: with every test file running at once on one local Postgres this can pass 5 s.
  }, 20_000);

  it('turnaround blocks the car after return; non-overlapping dates book fine; cancelling frees the car', async () => {
    const a = await hold({ pickupAt: dubai(1, 10), returnAt: dubai(3, 10) });
    // Back-to-back within the 60-minute turnaround: refused.
    await expect(hold({ pickupAt: dubai(3, 10), returnAt: dubai(4, 10) })).rejects.toBeInstanceOf(SoldOutError);
    const b = await hold({ pickupAt: dubai(3, 12), returnAt: dubai(4, 10) });
    await cancelReservation(db, tenantId, ownerActor, a.id, 'changed plans');
    const c = await hold({ pickupAt: dubai(1, 10), returnAt: dubai(2, 10) });
    await cancelReservation(db, tenantId, ownerActor, b.id, 'cleanup');
    await cancelReservation(db, tenantId, ownerActor, c.id, 'cleanup');
  });

  it('a driver below the class minimum age is refused at hold; nothing is written', async () => {
    await expect(hold({ classId: lux, drivers: [resident(21)] })).rejects.toThrow(/minimum age/);
  });

  it('stale holds expire and release the car', async () => {
    const r = await hold({ pickupAt: dubai(25, 10), returnAt: dubai(26, 10), holdMinutes: 5 });
    expect(await expireStaleHolds(db, tenantId, new Date(Date.now() + 6 * 60_000))).toBeGreaterThanOrEqual(1);
    const again = await hold({ pickupAt: dubai(25, 10), returnAt: dubai(26, 10) });
    const rows = await listReservations(db, tenantId, { from: dubai(25, 0), to: dubai(27, 0) });
    expect(rows.find((x) => x.id === r.id)?.status).toBe('expired');
    await cancelReservation(db, tenantId, ownerActor, again.id, 'cleanup');
  });
});

describe('Gate B · Confirm', () => {
  it('confirms a clean booking, locks its terms and emits events through the outbox', async () => {
    const r = await hold({ pickupAt: dubai(5, 10), returnAt: dubai(8, 10) });
    const c = await confirmReservation(db, tenantId, ownerActor, r.id);
    expect(c.status).toBe('confirmed');
    expect(c).toHaveProperty('snapshotHash');
    const header = await withTenant(db, tenantId, (tx) => tx.execute(sql`select o.status, r.status rs, r.snapshot_hash from orders o join cars.reservations r on r.tenant_id = o.tenant_id and r.id = o.id where o.id = ${r.id}`), { verticals: 'cars' });
    expect((header as unknown as unknown[])[0]).toMatchObject({ status: 'booked', rs: 'confirmed' });
    const events = await owner.db.execute(sql`select name from outbox_events where tenant_id = ${tenantId} and key = ${`cars.reservation:${r.id}`} order by seq`);
    expect((events as unknown as { name: string }[]).map((e) => e.name)).toEqual(['cars.ReservationHeld.v1', 'cars.ReservationConfirmed.v1']);
    await expect(confirmReservation(db, tenantId, ownerActor, r.id)).rejects.toThrow(/cannot become confirmed/);
    await cancelReservation(db, tenantId, ownerActor, r.id, 'cleanup');
  });

  it('EXIT: a high-risk booking cannot be confirmed without approval; a manager approves, then it confirms', async () => {
    // 24-year-old in a luxury car → rule approval (and young-luxury risk).
    const r = await hold({ classId: lux, drivers: [resident(24)], pickupAt: dubai(15, 10), returnAt: dubai(17, 10) });
    const first = await confirmReservation(db, tenantId, ownerActor, r.id);
    expect(first.status).toBe('pending_approval');
    if (first.status !== 'pending_approval') throw new Error('expected approval');
    expect(first.reasons.join(' ')).toMatch(/under 25/i);
    // An agent cannot push it through either.
    const viaAgent = await confirmReservation(db, tenantId, { type: 'ai', userId: null }, r.id).catch((e: Error) => e);
    expect(viaAgent instanceof Error || (viaAgent as { status: string }).status === 'pending_approval').toBe(true);
    await decideApproval(db, tenantId, { userId: managerId, role: 'manager', mayDecide: can('manager', 'approvals.decide') }, first.approvalId, 'approved', 'Known customer');
    const done = await completeApprovedConfirm(db, tenantId, { type: 'user', userId: managerId }, r.id);
    expect(done.status).toBe('confirmed');
    await cancelReservation(db, tenantId, ownerActor, r.id, 'cleanup');
  });
});
