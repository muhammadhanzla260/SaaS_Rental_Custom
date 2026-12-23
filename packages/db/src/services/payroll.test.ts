/**
 * Coach payroll against the database: the warehouse geofence day (arrive → leave for the venue →
 * back → leave after close-out), the GPS-checked switch, pay, manager fixes with reasons,
 * approval locking, CSV export, phone pairing and the maximum shift length.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, eq, sql } from 'drizzle-orm';
import { addDays, DEFAULT_PAYROLL_SETTINGS, orderSchema, parsePreferences, periodFor, previousPeriod, productSchema, utcToWallTime, wallTimeToUtc } from '@rental/core';
import { customerSchema } from '@rental/kernel';
import '@rental/platform-db/env';
import { createDb } from '../client';
import { auditLog, coachChecklists, memberships, tenants, timeClockEvents, timeShifts, users } from '../schema';
import { createProduct } from './catalog';
import { setOrderStaff } from './coach';
import { createCustomer } from '@rental/platform';
import { listLocations } from './locations';
import { createOrder, transitionOrder } from './orders';
import { setupOrganization, updatePreferences } from './organizations';
import {
  addShift, approvePeriod, closeOpenShifts, coachAppConfig, coachHours, deletePayRate, deleteShift, editShift, exportPayroll, payRateHistory, payrollOverview, periodApprovals,
  recordClockEvent, registerCoachDevice, reopenPeriod, resolveCoachDevice, reviewShortDay, revokeCoachDevice, setPayRate, shiftHistory, shortDayHistory,
} from './payroll';

const app = createDb(process.env.DATABASE_URL!, { max: 4 });
const owner = createDb(process.env.DATABASE_URL_OWNER!, { max: 2 });
const db = app.db;
const run = randomUUID().slice(0, 8);
const boss = { type: 'user' as const, userId: `pb-${run}` };
const alex = { type: 'user' as const, userId: `pa-${run}` };
const pat = { type: 'user' as const, userId: `pp-${run}` };
const sal = { type: 'user' as const, userId: `ps-${run}` };
const dee = { type: 'user' as const, userId: `pd-${run}` };
const prefs = parsePreferences({});
const TZ = 'America/Chicago';
const WAREHOUSE = { lat: 30.27, lng: -97.74 };
const atWarehouse = { lat: 30.2703, lng: -97.7401, accuracyM: 15 }; // ~35 m
const onTheRoad = { lat: 30.4, lng: -97.8, accuracyM: 10 }; // ~15 km
let tenantId = '';
let locationId = '';
let orderId = '';

const today = () => utcToWallTime(new Date(), TZ).date;
const minsAgo = (n: number) => new Date(Date.now() - n * 60_000);

async function enablePayroll(over: Partial<typeof DEFAULT_PAYROLL_SETTINGS> = {}) {
  await updatePreferences(db, tenantId, boss, 'payroll', { ...DEFAULT_PAYROLL_SETTINGS, enabled: true, setupConfirmed: true, showPayToCoach: true, ...over });
}
const closeOut = (id: string) =>
  owner.db.insert(coachChecklists).values({ tenantId, orderId: id, state: { saved: { closeout: new Date().toISOString() } } })
    .onConflictDoUpdate({ target: [coachChecklists.tenantId, coachChecklists.orderId], set: { state: { saved: { closeout: new Date().toISOString() } } } });
const shiftsOf = (userId: string) => owner.db.select().from(timeShifts).where(and(eq(timeShifts.tenantId, tenantId), eq(timeShifts.userId, userId))).orderBy(timeShifts.startedAt);

beforeAll(async () => {
  await owner.db.insert(users).values([
    { id: boss.userId!, name: 'Pay Boss', email: `pb-${run}@example.test` },
    { id: alex.userId!, name: 'Alex Coach', email: `pa-${run}@example.test` },
    { id: pat.userId!, name: 'Pat Crew', email: `pp-${run}@example.test` },
    { id: sal.userId!, name: 'Sam Salary', email: `ps-${run}@example.test` },
    { id: dee.userId!, name: 'Dee Dayrate', email: `pd-${run}@example.test` },
  ]);
  const t = await setupOrganization(db, { userId: boss.userId! }, {
    slug: `pay-${run}`, name: 'Pay Rentals',
    location: { name: 'Austin Warehouse', code: 'AUS', address: { line1: '700 Congress Ave', city: 'Austin', country: 'US', ...WAREHOUSE } },
    taxPercent: 8.25,
  });
  tenantId = t.id;
  await owner.db.insert(memberships).values([{ tenantId, userId: alex.userId!, role: 'coach' }, { tenantId, userId: pat.userId!, role: 'crew' }, { tenantId, userId: sal.userId!, role: 'crew' }, { tenantId, userId: dee.userId!, role: 'crew' }]);
  locationId = (await listLocations(db, tenantId))[0]!.id;
  const castle = await createProduct(db, tenantId, boss, productSchema.parse({ name: 'Castle', priceStaffed: 225, baseHours: 4, inventory: { [locationId]: { owned: 10 } } }));
  const customerId = (await createCustomer(db, tenantId, boss, customerSchema.parse({ firstName: 'Maria', lastName: 'G', email: `m-${run}@example.test`, phone: '512-555-0100', address: { country: 'US' } }))).id;
  // Tonight's event, late enough that it is still today in Chicago whenever the test runs.
  const date = today();
  const o = await createOrder(db, tenantId, boss, orderSchema.parse({
    customerId, locationId, startsAt: wallTimeToUtc(date, '23:00', TZ), endsAt: wallTimeToUtc(addDays(date, 1), '01:00', TZ),
    eventAddress: { line1: '1100 Congress Ave', city: 'Austin', country: 'US', lat: 30.2672, lng: -97.7431 },
    eventContactName: 'Maria', eventContactMobile: '512-555-0198', contactConfirmed: true, lines: [{ productId: castle.id, quantity: 1 }],
  }), prefs);
  await transitionOrder(db, tenantId, boss, o.id, 'book', prefs, { booking: { method: 'manual', payMethod: 'cash', amount: o.depositDueCents / 100 } });
  await setOrderStaff(db, tenantId, boss, o.id, [{ userId: alex.userId!, role: 'coach' }]);
  orderId = o.id;
});

afterAll(async () => {
  await owner.db.execute(sql`delete from audit_log where tenant_id = ${tenantId}::uuid`);
  await owner.db.delete(tenants).where(sql`${tenants.id} = ${tenantId}::uuid`);
  await owner.db.execute(sql`delete from users where id in (${boss.userId}, ${alex.userId}, ${pat.userId}, ${sal.userId}, ${dee.userId})`);
  await app.client.end();
  await owner.client.end();
});

describe('payroll off', () => {
  it('nothing is clocked until the workspace turns payroll on; the app watches no zones', async () => {
    const r = await recordClockEvent(db, tenantId, alex, { kind: 'enter', fix: atWarehouse, source: 'app' });
    expect(r).toMatchObject({ ok: false, outcome: 'payroll_off', clockedIn: false });
    expect((await coachAppConfig(db, tenantId, alex.userId!)).regions).toEqual([]);
    expect(await shiftsOf(alex.userId!)).toHaveLength(0);
  });
});

describe('the geofence day', () => {
  it('arrive → clock in; leave for the venue → keeps running; back → returned; leave after close-out → clock out', async () => {
    await enablePayroll();
    const cfg = await coachAppConfig(db, tenantId, alex.userId!);
    expect(cfg.regions).toEqual([{ id: locationId, name: 'Austin Warehouse', latitude: WAREHOUSE.lat, longitude: WAREHOUSE.lng, radius: 150 }]);

    const t0 = minsAgo(300);
    expect(await recordClockEvent(db, tenantId, alex, { kind: 'enter', fix: atWarehouse, source: 'app', at: t0 })).toMatchObject({ ok: true, outcome: 'clocked_in', clockedIn: true });
    expect(await recordClockEvent(db, tenantId, alex, { kind: 'exit', fix: onTheRoad, source: 'app', at: minsAgo(240) })).toMatchObject({ outcome: 'leaving_for_event', clockedIn: true });
    await closeOut(orderId);
    expect(await recordClockEvent(db, tenantId, alex, { kind: 'enter', fix: atWarehouse, source: 'app', at: minsAgo(60) })).toMatchObject({ outcome: 'returned' });
    const t3 = minsAgo(30);
    expect(await recordClockEvent(db, tenantId, alex, { kind: 'exit', fix: onTheRoad, source: 'app', at: t3 })).toMatchObject({ outcome: 'clocked_out', clockedIn: false });

    const [s] = await shiftsOf(alex.userId!);
    expect(s).toMatchObject({ status: 'closed', startSource: 'geofence', endSource: 'geofence', scheduled: true, locationId, workDate: utcToWallTime(t0, TZ).date });
    expect(s!.startedAt.getTime()).toBe(t0.getTime());
    expect(s!.endedAt!.getTime()).toBe(t3.getTime());
    expect(s!.returnedAt).not.toBeNull();
    const trail = await owner.db.select({ kind: timeClockEvents.kind, outcome: timeClockEvents.outcome }).from(timeClockEvents)
      .where(and(eq(timeClockEvents.tenantId, tenantId), eq(timeClockEvents.userId, alex.userId!))).orderBy(timeClockEvents.receivedAt);
    expect(trail.map((e) => `${e.kind}:${e.outcome}`)).toEqual(['enter:payroll_off', 'enter:clocked_in', 'exit:leaving_for_event', 'enter:returned', 'exit:clocked_out']);
  });

  it('coming back again after the day is done does not start a new shift', async () => {
    expect(await recordClockEvent(db, tenantId, alex, { kind: 'enter', fix: atWarehouse, source: 'app' })).toMatchObject({ outcome: 'events_done', clockedIn: false });
  });

  it('refuses a signal more than two days late, and a geofence arrival whose GPS is far away', async () => {
    expect(await recordClockEvent(db, tenantId, alex, { kind: 'enter', fix: atWarehouse, source: 'app', at: minsAgo(60 * 50) })).toMatchObject({ ok: false, outcome: 'too_late' });
    expect(await recordClockEvent(db, tenantId, pat, { kind: 'enter', fix: onTheRoad, source: 'app' })).toMatchObject({ outcome: 'fix_disagrees' });
  });
});

describe('the switch', () => {
  it('needs a location at the warehouse to clock in; with no event that day the shift is unscheduled', async () => {
    expect(await recordClockEvent(db, tenantId, pat, { kind: 'enter', fix: atWarehouse, source: 'app' })).toMatchObject({ outcome: 'no_event_today' });
    expect(await recordClockEvent(db, tenantId, pat, { kind: 'switch_on', fix: null, source: 'web' })).toMatchObject({ ok: false, outcome: 'no_location' });
    const far = await recordClockEvent(db, tenantId, pat, { kind: 'switch_on', fix: onTheRoad, source: 'web' });
    expect(far).toMatchObject({ ok: false, outcome: 'outside_zone' });
    expect(far.message).toMatch(/mi from Austin Warehouse/);
    expect(await recordClockEvent(db, tenantId, pat, { kind: 'switch_on', fix: atWarehouse, source: 'web', at: minsAgo(120) })).toMatchObject({ ok: true, outcome: 'clocked_in' });
    expect(await recordClockEvent(db, tenantId, pat, { kind: 'switch_on', fix: atWarehouse, source: 'web' })).toMatchObject({ ok: false, outcome: 'already_open' });
  });

  it('clocks out anywhere, flagged when away from the warehouse', async () => {
    expect(await recordClockEvent(db, tenantId, pat, { kind: 'switch_off', fix: onTheRoad, source: 'web' })).toMatchObject({ ok: true, outcome: 'clocked_out' });
    const [s] = await shiftsOf(pat.userId!);
    expect(s).toMatchObject({ scheduled: false, startSource: 'switch', endSource: 'switch' });
    expect(s!.flags).toEqual(['unscheduled', 'clock_out_away']);
  });

  it('“warehouse only” clock-out refuses away from the warehouse', async () => {
    await enablePayroll({ manualClockOut: 'warehouse_only' });
    await recordClockEvent(db, tenantId, pat, { kind: 'switch_on', fix: atWarehouse, source: 'web', at: minsAgo(20) });
    expect(await recordClockEvent(db, tenantId, pat, { kind: 'switch_off', fix: onTheRoad, source: 'web' })).toMatchObject({ ok: false, outcome: 'outside_zone', clockedIn: true });
    expect(await recordClockEvent(db, tenantId, pat, { kind: 'switch_off', fix: atWarehouse, source: 'web' })).toMatchObject({ ok: true, outcome: 'clocked_out' });
    await enablePayroll();
  });

  it('only coaches and crew log hours', async () => {
    await expect(recordClockEvent(db, tenantId, boss, { kind: 'switch_on', fix: atWarehouse, source: 'web' })).rejects.toThrow('coaches and crew');
  });
});

describe('hours and pay', () => {
  it('the coach sees this period’s shift, hours and pay at their rate', async () => {
    await setPayRate(db, tenantId, boss, alex.userId!, { payType: 'hourly', rateCents: 2000, overtimeExempt: false, effectiveFrom: '2026-01-01' });
    const h = await coachHours(db, tenantId, alex.userId!);
    expect(h.enabled).toBe(true);
    expect(h.open).toBeNull();
    expect(h.totals.minutes).toBe(270);
    expect(h.pay).toMatchObject({ totalCents: 9000, payType: 'hourly', rateCents: 2000, missingRate: false });
    expect(h.days[0]!.shifts[0]!.minutes).toBe(270);
    // Pat has hours and no rate: the manager sees it.
    const o = await payrollOverview(db, tenantId);
    const p = o.people.find((x) => x.userId === pat.userId)!;
    expect(p.pay!.missingRate).toBe(true);
    expect(p.flagged).toBe(2);
    expect(o.people.map((x) => x.name)).toEqual(['Alex Coach', 'Dee Dayrate', 'Pat Crew', 'Sam Salary']);
  });

  it('pay can be hidden from coaches', async () => {
    await enablePayroll({ showPayToCoach: false });
    expect((await coachHours(db, tenantId, alex.userId!)).pay).toBeNull();
    await enablePayroll();
  });
});

describe('the manager', () => {
  it('fixes a shift with a reason (kept in its history) and refuses overlaps', async () => {
    const [s] = await shiftsOf(alex.userId!);
    await expect(editShift(db, tenantId, boss, s!.id, { startedAt: s!.startedAt, endedAt: s!.endedAt, locationId }, '')).rejects.toThrow('Say why');
    const later = new Date(s!.endedAt!.getTime() + 15 * 60_000);
    const e = await editShift(db, tenantId, boss, s!.id, { startedAt: s!.startedAt, endedAt: later, locationId }, 'Unloaded the truck after he left');
    expect(e.flags).toContain('edited');
    expect(e.endSource).toBe('manager');
    const h = await shiftHistory(db, tenantId, s!.id);
    expect(h.changes.map((c) => c.action)).toEqual(['payroll.clock_in', 'payroll.clock_out', 'payroll.shift_edited']);
    expect((h.changes[2]!.changes as { reason: string }).reason).toBe('Unloaded the truck after he left');
    expect(h.events).toHaveLength(4);
    await expect(addShift(db, tenantId, boss, alex.userId!, { startedAt: s!.startedAt, endedAt: later, locationId }, 'duplicate')).rejects.toThrow('overlaps');
  });

  it('approves an ended period, which locks it; reopening needs a reason', async () => {
    const settings = { ...DEFAULT_PAYROLL_SETTINGS, enabled: true };
    const current = periodFor(today(), settings);
    await expect(approvePeriod(db, tenantId, boss, current)).rejects.toThrow('once it has ended');
    const prev = previousPeriod(current, settings);
    const s = await addShift(db, tenantId, boss, alex.userId!, { startedAt: wallTimeToUtc(prev.start, '08:00', TZ), endedAt: wallTimeToUtc(prev.start, '16:30', TZ), locationId }, 'Paper timesheet');
    expect(s).toMatchObject({ workDate: prev.start, startSource: 'manager', flags: ['added_by_manager'] });
    await expect(exportPayroll(db, tenantId, boss, prev, 'summary')).rejects.toThrow('Approve the pay period');
    await approvePeriod(db, tenantId, boss, prev);
    await expect(approvePeriod(db, tenantId, boss, prev)).rejects.toThrow('already approved');
    await expect(deleteShift(db, tenantId, boss, s.id, 'mistake')).rejects.toThrow('approved');
    await expect(addShift(db, tenantId, boss, alex.userId!, { startedAt: wallTimeToUtc(prev.end, '08:00', TZ), endedAt: wallTimeToUtc(prev.end, '09:00', TZ), locationId }, 'late paper')).rejects.toThrow('locked');
    await expect(setPayRate(db, tenantId, boss, alex.userId!, { payType: 'hourly', rateCents: 2500, overtimeExempt: false, effectiveFrom: prev.start })).rejects.toThrow('already approved');

    const out = await exportPayroll(db, tenantId, boss, prev, 'summary');
    expect(out.filename).toBe(`payroll-summary-${prev.start}-to-${prev.end}.csv`);
    const [head, row] = out.body.trim().split('\r\n');
    expect(head).toMatch(/^Period start,Period end,Name,Email,Pay type,Rate/);
    expect(row).toContain('Alex Coach');
    expect(row).toContain(',Hourly,20.00,1,0,8.5,0,8.5,170.00,0.00,0.00,170.00,');
    const shifts = await exportPayroll(db, tenantId, boss, prev, 'shifts');
    expect(shifts.body).toContain(`${prev.start},Alex Coach,`);
    expect(shifts.body).toContain(`,08:00,${prev.start},16:30,8.5,0,manager,manager,approved,added_by_manager,`);

    await expect(reopenPeriod(db, tenantId, boss, prev, '')).rejects.toThrow('Say why');
    await reopenPeriod(db, tenantId, boss, prev, 'Wrong hours on the 1st');
    await deleteShift(db, tenantId, boss, s.id, 'Entered twice');
    expect(await owner.db.select().from(timeShifts).where(eq(timeShifts.id, s.id))).toHaveLength(0);
    const log = await owner.db.select({ action: auditLog.action }).from(auditLog).where(and(eq(auditLog.tenantId, tenantId), eq(auditLog.entityType, 'payroll_period'))).orderBy(auditLog.at);
    expect(log.map((l) => l.action)).toEqual(['payroll.period_approved', 'payroll.exported', 'payroll.exported', 'payroll.period_reopened']);
  });

  it('a shift left open past the maximum closes there, flagged', async () => {
    const [o] = await owner.db.insert(timeShifts).values({ tenantId, userId: pat.userId!, locationId, workDate: today(), startedAt: minsAgo(17 * 60), startSource: 'switch', status: 'open', scheduled: false }).returning({ id: timeShifts.id });
    const h = await coachHours(db, tenantId, pat.userId!);
    expect(h.open).toBeNull();
    const s = (await shiftsOf(pat.userId!)).find((x) => x.id === o!.id)!;
    expect(s).toMatchObject({ status: 'closed', endSource: 'auto_limit' });
    expect(s.flags).toContain('auto_closed');
    expect(s.endedAt!.getTime() - s.startedAt.getTime()).toBe(16 * 3600_000);
  });
});

describe('the phone app', () => {
  it('pairs a phone; its token finds the coach; pairing the same phone again or removing it revokes the old token', async () => {
    const a = await registerCoachDevice(db, tenantId, alex, { platform: 'ios', label: 'iPhone 15', appVersion: '1.0.0' });
    expect(a.token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(await resolveCoachDevice(db, a.token)).toEqual({ tenantId, deviceId: a.deviceId, userId: alex.userId, role: 'coach' });
    const other = await registerCoachDevice(db, tenantId, alex, { platform: 'ios', label: 'Work iPhone' });
    const b = await registerCoachDevice(db, tenantId, alex, { platform: 'ios', label: 'iPhone 15' });
    expect(await resolveCoachDevice(db, a.token)).toBeNull();
    expect(await resolveCoachDevice(db, other.token)).not.toBeNull(); // a second phone stays paired
    await revokeCoachDevice(db, tenantId, boss, other.deviceId);
    expect(await resolveCoachDevice(db, 'not-a-token')).toBeNull();
    await revokeCoachDevice(db, tenantId, boss, b.deviceId);
    expect(await resolveCoachDevice(db, b.token)).toBeNull();
    await expect(registerCoachDevice(db, tenantId, boss, { platform: 'android' })).rejects.toThrow('coaches and crew');
  });

  it('a disabled member’s phone stops working', async () => {
    const c = await registerCoachDevice(db, tenantId, pat, { platform: 'android' });
    await owner.db.update(memberships).set({ status: 'disabled' }).where(and(eq(memberships.tenantId, tenantId), eq(memberships.userId, pat.userId!)));
    expect(await resolveCoachDevice(db, c.token)).toBeNull();
    await owner.db.update(memberships).set({ status: 'active' }).where(and(eq(memberships.tenantId, tenantId), eq(memberships.userId, pat.userId!)));
  });
});

describe('approvals keep what was paid', () => {
  const settings = () => ({ ...DEFAULT_PAYROLL_SETTINGS, enabled: true });
  const p2 = () => previousPeriod(previousPeriod(periodFor(today(), settings()), settings()), settings());

  it('rates are history: replacing or removing ends a row, never overwrites it', async () => {
    const from = addDays(p2().start, -60);
    await setPayRate(db, tenantId, boss, pat.userId!, { payType: 'hourly', rateCents: 1800, overtimeExempt: false, effectiveFrom: from, note: 'Start rate' });
    await setPayRate(db, tenantId, boss, pat.userId!, { payType: 'hourly', rateCents: 1900, overtimeExempt: false, effectiveFrom: from });
    const h = await payRateHistory(db, tenantId, pat.userId!);
    expect(h).toHaveLength(2);
    expect(h.find((r) => r.rateCents === 1800)).toMatchObject({ inForce: false, endReason: 'replaced', createdBy: 'Pay Boss', endedBy: 'Pay Boss', note: 'Start rate' });
    expect(h.find((r) => r.rateCents === 1900)).toMatchObject({ inForce: true, endReason: null });
    await expect(setPayRate(db, tenantId, boss, boss.userId!, { payType: 'hourly', rateCents: 100, overtimeExempt: false, effectiveFrom: from })).rejects.toThrow('coaches and crew');
  });

  it('an approved period keeps its pay: salary with no shifts is paid, earlier rate changes are refused, the export is the approval', async () => {
    const p = p2();
    await setPayRate(db, tenantId, boss, sal.userId!, { payType: 'salary', rateCents: 400000, overtimeExempt: true, effectiveFrom: addDays(p.start, -30) });
    await addShift(db, tenantId, boss, pat.userId!, { startedAt: wallTimeToUtc(p.start, '08:00', TZ), endedAt: wallTimeToUtc(p.start, '16:00', TZ), locationId }, 'Paper timesheet');
    await approvePeriod(db, tenantId, boss, p);

    const [a] = await periodApprovals(db, tenantId, p);
    const people = a!.snapshot.people;
    expect(people.find((x) => x.userId === sal.userId)).toMatchObject({ totalCents: 400000, name: 'Sam Salary' });
    expect(people.find((x) => x.userId === pat.userId)).toMatchObject({ minutes: 480, totalCents: 15200, ratesUsed: [expect.objectContaining({ rateCents: 1900 })] });

    // A rate dated before the period (in force during it) would change approved pay: refused, both ways.
    const patRate = (await payRateHistory(db, tenantId, pat.userId!)).find((r) => r.inForce)!;
    await expect(setPayRate(db, tenantId, boss, pat.userId!, { payType: 'hourly', rateCents: 9900, overtimeExempt: false, effectiveFrom: addDays(p.start, -1) })).rejects.toThrow('already approved');
    await expect(deletePayRate(db, tenantId, boss, patRate.id)).rejects.toThrow('already approved');
    // A raise after the period is fine and does not change the approved export.
    await setPayRate(db, tenantId, boss, pat.userId!, { payType: 'hourly', rateCents: 2500, overtimeExempt: false, effectiveFrom: addDays(p.end, 1) });
    const out = (await exportPayroll(db, tenantId, boss, p, 'summary')).body;
    expect(out).toContain('Sam Salary');
    expect(out).toContain(',4000.00,');
    expect(out).toContain(',Hourly,19.00,1,0,8,0,8,152.00,0.00,0.00,152.00,');

    // Reopen and approve again: both approvals stay on record.
    await reopenPeriod(db, tenantId, boss, p, 'Checking Sam');
    await approvePeriod(db, tenantId, boss, p);
    const list = await periodApprovals(db, tenantId, p);
    expect(list).toHaveLength(2);
    expect(list.filter((x) => x.reopenedAt)).toHaveLength(1);
    expect(list.find((x) => x.reopenedAt)).toMatchObject({ reopenReason: 'Checking Sam', reopenedBy: 'Pay Boss' });
    await reopenPeriod(db, tenantId, boss, p, 'Test done');
  });

  it('a late phone signal cannot change an approved period; a zone signal without GPS is flagged', async () => {
    // Weekly periods starting today: last week ended yesterday, so a 30-hour-old signal falls in it.
    const weekday = (['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'] as const)[new Date(`${today()}T12:00:00Z`).getUTCDay()]!;
    await enablePayroll({ period: 'weekly', weekStartsOn: weekday, autoClockIn: 'always' });
    const s = { ...DEFAULT_PAYROLL_SETTINGS, period: 'weekly' as const, weekStartsOn: weekday };
    const last = previousPeriod(periodFor(today(), s), s);
    await closeOpenShifts(db, tenantId, boss);
    await approvePeriod(db, tenantId, boss, last);
    const late = await recordClockEvent(db, tenantId, pat, { kind: 'enter', fix: atWarehouse, at: minsAgo(30 * 60), source: 'app' });
    expect(late).toMatchObject({ ok: false, outcome: 'period_locked' });
    await reopenPeriod(db, tenantId, boss, last, 'Test done');

    const z = await recordClockEvent(db, tenantId, pat, { kind: 'enter', fix: null, regionId: locationId, source: 'app' });
    expect(z).toMatchObject({ ok: true, outcome: 'clocked_in' });
    const shift = (await shiftsOf(pat.userId!)).find((x) => x.id === z.shiftId)!;
    expect(shift.flags).toContain('no_gps');
    expect(shift.startLat).toBeNull(); // no made-up position
    expect(await closeOpenShifts(db, tenantId, boss)).toBe(1);
    expect((await shiftsOf(pat.userId!)).find((x) => x.id === z.shiftId)!.flags).toContain('closed_payroll_off');
  });

  it('a departure the phone sends late ends a shift the limit had closed, at the real time', async () => {
    const enter = await recordClockEvent(db, tenantId, pat, { kind: 'enter', fix: atWarehouse, at: minsAgo(20 * 60), source: 'app' });
    expect(enter.outcome).toBe('clocked_in');
    const exit = await recordClockEvent(db, tenantId, pat, { kind: 'exit', fix: onTheRoad, at: minsAgo(19 * 60), source: 'app' });
    expect(exit).toMatchObject({ ok: true, outcome: 'late_close' });
    const shift = (await shiftsOf(pat.userId!)).find((x) => x.id === enter.shiftId)!;
    expect(Math.round((shift.endedAt!.getTime() - shift.startedAt.getTime()) / 60_000)).toBe(60);
    expect(shift.flags).toContain('late_signal');
    expect(shift.flags).not.toContain('auto_closed');
    await enablePayroll();
  });
});

describe('short days on the day rate', () => {
  it('a day under the minimum waits for an approval with a note; the period cannot be approved until then', async () => {
    const settings = { ...DEFAULT_PAYROLL_SETTINGS, enabled: true };
    const p3 = previousPeriod(previousPeriod(previousPeriod(periodFor(today(), settings), settings), settings), settings);
    await setPayRate(db, tenantId, boss, dee.userId!, { payType: 'daily', rateCents: 15000, overtimeExempt: true, effectiveFrom: addDays(p3.start, -10) });
    await addShift(db, tenantId, boss, dee.userId!, { startedAt: wallTimeToUtc(p3.start, '10:00', TZ), endedAt: wallTimeToUtc(p3.start, '10:01', TZ), locationId }, 'Came in, sent home');
    await expect(approvePeriod(db, tenantId, boss, p3)).rejects.toThrow('short day-rate day');
    await expect(reviewShortDay(db, tenantId, boss, dee.userId!, p3.start, 'pay', 'x')).rejects.toThrow('Say why');
    await expect(reviewShortDay(db, tenantId, boss, dee.userId!, addDays(p3.start, 1), 'pay', 'No shift that day')).rejects.toThrow('not a short day');
    await expect(reviewShortDay(db, tenantId, boss, boss.userId!, p3.start, 'pay', 'Owner is not crew')).rejects.toThrow('coaches and crew');
    await reviewShortDay(db, tenantId, boss, dee.userId!, p3.start, 'no_pay', 'Sent home, not paid');
    await reviewShortDay(db, tenantId, boss, dee.userId!, p3.start, 'pay', 'Agreed to pay: we cancelled late');
    const h = await shortDayHistory(db, tenantId, dee.userId!, p3.start);
    expect(h.map((x) => [x.decision, x.inForce])).toEqual([['pay', true], ['no_pay', false]]);
    expect(h[0]).toMatchObject({ note: 'Agreed to pay: we cancelled late', decidedBy: 'Pay Boss' });
    await approvePeriod(db, tenantId, boss, p3);
    const [a] = await periodApprovals(db, tenantId, p3);
    expect(a!.snapshot.people.find((x) => x.userId === dee.userId)).toMatchObject({ totalCents: 15000, heldCents: 0, shortDays: [expect.objectContaining({ decision: 'pay' })] });
    await expect(reviewShortDay(db, tenantId, boss, dee.userId!, p3.start, 'no_pay', 'Changed my mind')).rejects.toThrow('locked');
    await reopenPeriod(db, tenantId, boss, p3, 'Test done');
  });
});
