/**
 * Coach payroll (MGM, 22 Dec 2026). Hours come from two places:
 *  - the coach phone app: the warehouse geofence reports enter / exit, even while the app is closed;
 *  - the Clock in / Clock out switch (phone app or web portal), which must prove by GPS that the
 *    coach is at a warehouse to clock in.
 * Every signal is stored (time_clock_events) with what it did; @rental/core decideClock holds the
 * rules. Managers fix shifts with a reason (audit_log, entity "time_shift"), approve a pay period
 * (locks it and the rates it was paid on) and export it. Pay rates are effective from a date, so a
 * raise never rewrites the past, and are never overwritten: every rate and every approval stays on
 * record (payRateHistory, periodApprovals).
 *
 * Concurrency: approving / reopening a period takes the workspace's payroll lock exclusively; clock
 * signals, shift edits and rate changes take it shared, so none can slip in while a period is approved.
 */
import { randomBytes } from 'node:crypto';
import { and, asc, desc, eq, gte, inArray, isNull, lte, ne, or, sql } from 'drizzle-orm';
import {
  computePayroll, decideClock, decimalHours, nearestWarehouse, nextPeriod, parseLocationSettings, parsePreferences, PAY_TYPE_LABELS, periodFor, previousPeriod,
  workweekStart, type ClockEventKind, type ClockFix, type DayEvents, type PayRate, type PayRateInput, type PayrollSettings, type Period, type PersonPay, type Warehouse,
} from '@rental/core';
import { sha256Hex } from '@rental/platform-db';
import { type Actor, audit, OrgError } from '@rental/platform';
import { withTenant, type Db, type Tx } from '../client';
import {
  auditLog, coachChecklists, coachDevices, locations, memberships, orders, orderStaff, payrollDayReviews, payrollPayRates, payrollPeriods, tenants, timeClockEvents, timeShifts, users,
  type TimeShiftRow,
} from '../schema';

const FIELD = ['coach', 'crew'];
const shiftEntity = (id: string) => ({ type: 'time_shift', id });
/** A Date inside raw sql (postgres-js wants strings there). */
const ts = (d: Date) => sql`${d.toISOString()}::timestamptz`;
/** A phone that was offline may send an event late; older than this it is refused (the manager adds the shift). */
const MAX_EVENT_AGE_MS = 48 * 3600_000;

export const localDate = (at: Date, timeZone: string) =>
  new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(at);

async function prefsTx(tx: Tx, tenantId: string) {
  const [t] = await tx.select({ settings: tenants.settings, timezone: tenants.timezone, currency: tenants.currency }).from(tenants).where(eq(tenants.id, tenantId)).limit(1);
  if (!t) throw new OrgError('Organization not found.', 'not_found');
  return { payroll: parsePreferences(t.settings).payroll, timezone: t.timezone, currency: t.currency };
}

/** Warehouses with a map pin: the clock-in zones (a location may set its own radius). */
async function warehousesTx(tx: Tx, tenantId: string, settings: PayrollSettings): Promise<Warehouse[]> {
  const rows = await tx
    .select({ id: locations.id, name: locations.name, lat: locations.lat, lng: locations.lng, timezone: locations.timezone, settings: locations.settings })
    .from(locations)
    .where(and(eq(locations.tenantId, tenantId), eq(locations.isActive, true)))
    .orderBy(desc(locations.isPrimary), asc(locations.name));
  return rows
    .filter((r) => r.lat != null && r.lng != null)
    .map((r) => ({ id: r.id, name: r.name, lat: r.lat!, lng: r.lng!, timezone: r.timezone, radiusM: parseLocationSettings(r.settings).geofenceRadiusM ?? settings.radiusMeters }));
}

/** The person's events on a local date (booked or done, by each order's own location time zone), and whether each is closed out. */
async function dayEventsTx(tx: Tx, tenantId: string, userId: string, date: string): Promise<DayEvents> {
  const rows = await tx
    .select({ orderId: orders.id, status: orders.status, closeout: sql<string | null>`${coachChecklists.state} -> 'saved' ->> 'closeout'` })
    .from(orderStaff)
    .innerJoin(orders, and(eq(orders.tenantId, orderStaff.tenantId), eq(orders.id, orderStaff.orderId)))
    .innerJoin(locations, and(eq(locations.tenantId, orders.tenantId), eq(locations.id, orders.locationId)))
    .leftJoin(coachChecklists, and(eq(coachChecklists.tenantId, orders.tenantId), eq(coachChecklists.orderId, orders.id)))
    .where(and(
      eq(orderStaff.tenantId, tenantId), eq(orderStaff.userId, userId), inArray(orders.status, ['booked', 'completed']),
      sql`(${orders.eventStartsAt} at time zone ${locations.timezone})::date = ${date}::date`,
    ));
  return rows.map((r) => ({ orderId: r.orderId, closedOut: !!r.closeout || r.status === 'completed' }));
}

/** Events each person worked in a date range (one per order), for per-event pay. */
async function eventsWorkedTx(tx: Tx, tenantId: string, from: string, to: string, userIds?: string[]) {
  const rows = await tx
    .select({ userId: orderStaff.userId, date: sql<string>`to_char((${orders.eventStartsAt} at time zone ${locations.timezone})::date, 'YYYY-MM-DD')` })
    .from(orderStaff)
    .innerJoin(orders, and(eq(orders.tenantId, orderStaff.tenantId), eq(orders.id, orderStaff.orderId)))
    .innerJoin(locations, and(eq(locations.tenantId, orders.tenantId), eq(locations.id, orders.locationId)))
    .leftJoin(coachChecklists, and(eq(coachChecklists.tenantId, orders.tenantId), eq(coachChecklists.orderId, orders.id)))
    .where(and(
      eq(orderStaff.tenantId, tenantId),
      userIds ? inArray(orderStaff.userId, userIds.length ? userIds : ['-']) : undefined,
      or(eq(orders.status, 'completed'), and(eq(orders.status, 'booked'), sql`${coachChecklists.state} -> 'saved' ->> 'closeout' is not null`)),
      sql`(${orders.eventStartsAt} at time zone ${locations.timezone})::date between ${from}::date and ${to}::date`,
    ));
  return rows;
}

/** The workspace's payroll lock (see the top of this file). */
async function payrollLock(tx: Tx, tenantId: string, mode: 'shared' | 'exclusive') {
  const key = `payroll:${tenantId}`;
  await tx.execute(mode === 'exclusive' ? sql`select pg_advisory_xact_lock(hashtext(${key}))` : sql`select pg_advisory_xact_lock_shared(hashtext(${key}))`);
}

/** Rates in force (not replaced or removed). */
async function ratesTx(tx: Tx, tenantId: string, userIds?: string[]): Promise<(PayRate & { id: string; createdAt: Date })[]> {
  const rows = await tx.select().from(payrollPayRates).where(and(
    eq(payrollPayRates.tenantId, tenantId), isNull(payrollPayRates.endedAt),
    userIds ? inArray(payrollPayRates.userId, userIds.length ? userIds : ['-']) : undefined,
  )).orderBy(asc(payrollPayRates.effectiveFrom));
  return rows.map((r) => ({ id: r.id, userId: r.userId, payType: r.payType as PayRate['payType'], rateCents: r.rateCents, overtimeExempt: r.overtimeExempt, effectiveFrom: r.effectiveFrom, createdAt: r.createdAt }));
}

/** Open shifts past the workspace's maximum length close there, flagged for the manager. */
async function closeOverdueTx(tx: Tx, tenantId: string, settings: PayrollSettings, now: Date) {
  const limit = sql`${timeShifts.startedAt} + make_interval(mins => ${Math.round(settings.maxShiftHours * 60)})`;
  const closed = await tx
    .update(timeShifts)
    .set({ endedAt: sql`${limit}`, status: 'closed', endSource: 'auto_limit', flags: sql`array_append(${timeShifts.flags}, 'auto_closed')`, updatedAt: now })
    .where(and(eq(timeShifts.tenantId, tenantId), eq(timeShifts.status, 'open'), sql`${limit} < ${ts(now)}`))
    .returning({ id: timeShifts.id });
  for (const c of closed) await audit(tx, tenantId, { type: 'system', userId: null }, shiftEntity(c.id), 'payroll.auto_closed', { maxShiftHours: settings.maxShiftHours });
}

async function membershipIdOf(tx: Tx, tenantId: string, userId: string) {
  const [m] = await tx.select({ id: memberships.id }).from(memberships).where(and(eq(memberships.tenantId, tenantId), eq(memberships.userId, userId))).limit(1);
  return m?.id ?? null;
}
const memberEntity = (id: string | null) => ({ type: 'membership', id: id ?? '00000000-0000-0000-0000-000000000000' });

async function openShiftTx(tx: Tx, tenantId: string, userId: string) {
  const [s] = await tx.select().from(timeShifts).where(and(eq(timeShifts.tenantId, tenantId), eq(timeShifts.userId, userId), eq(timeShifts.status, 'open'))).limit(1).for('update');
  return s ?? null;
}

/** The approval in force for a period, if any. */
async function approvalOf(tx: Tx, tenantId: string, period: Period) {
  const [a] = await tx.select().from(payrollPeriods)
    .where(and(eq(payrollPeriods.tenantId, tenantId), eq(payrollPeriods.startsOn, period.start), eq(payrollPeriods.endsOn, period.end), isNull(payrollPeriods.reopenedAt))).limit(1);
  return a ?? null;
}

async function isLocked(tx: Tx, tenantId: string, date: string) {
  const [p] = await tx.select({ id: payrollPeriods.id }).from(payrollPeriods)
    .where(and(eq(payrollPeriods.tenantId, tenantId), isNull(payrollPeriods.reopenedAt), lte(payrollPeriods.startsOn, date), gte(payrollPeriods.endsOn, date))).limit(1);
  return !!p;
}

async function assertNotLocked(tx: Tx, tenantId: string, date: string) {
  if (await isLocked(tx, tenantId, date)) throw new OrgError('That pay period is approved and locked. Reopen it first.', 'conflict');
}

/**
 * A rate effective from `from` is used until the person's next rate: refuse the change if an
 * approved period falls in that stretch (it would change pay that was already approved).
 */
async function assertRateWindowOpen(tx: Tx, tenantId: string, userId: string, from: string) {
  const [next] = await tx.select({ from: payrollPayRates.effectiveFrom }).from(payrollPayRates)
    .where(and(eq(payrollPayRates.tenantId, tenantId), eq(payrollPayRates.userId, userId), isNull(payrollPayRates.endedAt), sql`${payrollPayRates.effectiveFrom} > ${from}::date`))
    .orderBy(asc(payrollPayRates.effectiveFrom)).limit(1);
  const [p] = await tx.select({ start: payrollPeriods.startsOn, end: payrollPeriods.endsOn }).from(payrollPeriods)
    .where(and(
      eq(payrollPeriods.tenantId, tenantId), isNull(payrollPeriods.reopenedAt), gte(payrollPeriods.endsOn, from),
      next ? sql`${payrollPeriods.startsOn} < ${next.from}::date` : undefined,
    )).orderBy(asc(payrollPeriods.startsOn)).limit(1);
  if (p) throw new OrgError(`This rate change would change pay already approved (${p.start} to ${p.end}). Date it after that period, or reopen the period first.`, 'conflict');
}

// --- the clock ----------------------------------------------------------------------------------

export type ClockInput = {
  kind: ClockEventKind; fix: ClockFix | null; at?: Date | null; source: 'app' | 'web'; deviceId?: string | null;
  /** The geofence zone the phone reported (a warehouse id): stands in for a fix when the phone had none. */
  regionId?: string | null;
};
export type ClockResult = { ok: boolean; outcome: string; message: string; shiftId: string | null; clockedIn: boolean };

/**
 * One clock signal from the coach (geofence or switch). Never throws for a refused switch: the
 * refusal is stored and returned, so the coach sees why and the manager sees the attempt.
 */
export function recordClockEvent(db: Db, tenantId: string, actor: Actor & { userId: string }, input: ClockInput, now = new Date()): Promise<ClockResult> {
  return withTenant(db, tenantId, async (tx) => {
    const userId = actor.userId;
    // One person's signals one at a time (two geofence events can land together).
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`clock:${tenantId}:${userId}`}))`);
    await payrollLock(tx, tenantId, 'shared');
    const [m] = await tx.select({ role: memberships.role }).from(memberships).where(and(eq(memberships.tenantId, tenantId), eq(memberships.userId, userId), eq(memberships.status, 'active'))).limit(1);
    if (!m || !FIELD.includes(m.role)) throw new OrgError('Hours are logged by coaches and crew.', 'forbidden');
    const { payroll: settings, timezone } = await prefsTx(tx, tenantId);
    await closeOverdueTx(tx, tenantId, settings, now);

    let at = input.at && !Number.isNaN(input.at.getTime()) ? input.at : now;
    if (at.getTime() > now.getTime()) at = now;
    const log = async (outcome: string, message: string, shiftId: string | null, near: ReturnType<typeof nearestWarehouse>) => {
      await tx.insert(timeClockEvents).values({
        tenantId, userId, shiftId, kind: input.kind, source: input.source, deviceId: input.deviceId ?? null, locationId: near?.warehouse.id ?? zone?.id ?? null,
        lat: input.fix?.lat ?? null, lng: input.fix?.lng ?? null, accuracyM: input.fix?.accuracyM == null ? null : Math.round(input.fix.accuracyM),
        distanceM: near?.distanceM ?? null, happenedAt: at, receivedAt: now, outcome, message,
      });
    };

    const warehouses = await warehousesTx(tx, tenantId, settings);
    // A zone crossing the phone reported without a GPS fix: it can clock in, flagged "no GPS".
    const zone = !input.fix && input.kind === 'enter' && input.regionId ? warehouses.find((x) => x.id === input.regionId) ?? null : null;
    const near = input.fix ? nearestWarehouse(input.fix, warehouses) : null;
    if (now.getTime() - at.getTime() > MAX_EVENT_AGE_MS) {
      const message = 'This signal arrived more than two days late, so it was not used. Ask your manager to add the shift.';
      await log('too_late', message, null, near);
      return { ok: false, outcome: 'too_late', message, shiftId: null, clockedIn: !!(await openShiftTx(tx, tenantId, userId)) };
    }

    const open = await openShiftTx(tx, tenantId, userId);
    if (!open && input.kind === 'exit') {
      // An offline phone's queue: its arrival opened a shift that then hit the shift limit before the
      // departure arrived. The departure is the real end, so the shift ends there instead.
      const [capped] = await tx.select().from(timeShifts).where(and(
        eq(timeShifts.tenantId, tenantId), eq(timeShifts.userId, userId), eq(timeShifts.endSource, 'auto_limit'), eq(timeShifts.status, 'closed'),
        sql`${timeShifts.startedAt} <= ${ts(at)} and ${timeShifts.endedAt} >= ${ts(at)}`,
      )).orderBy(desc(timeShifts.startedAt)).limit(1).for('update');
      if (capped && !(await isLocked(tx, tenantId, capped.workDate))) {
        const flags = [...capped.flags.filter((f) => f !== 'auto_closed'), 'late_signal'];
        await tx.update(timeShifts).set({ endedAt: at, endSource: 'geofence', flags, updatedAt: now, endLat: input.fix?.lat ?? null, endLng: input.fix?.lng ?? null, endAccuracyM: input.fix?.accuracyM == null ? null : Math.round(input.fix.accuracyM), endDistanceM: near?.distanceM ?? null })
          .where(and(eq(timeShifts.tenantId, tenantId), eq(timeShifts.id, capped.id)));
        await audit(tx, tenantId, actor, shiftEntity(capped.id), 'payroll.clock_out', { source: 'geofence', late: true, wasCappedAt: capped.endedAt });
        const message = 'Left the warehouse (sent late): clocked out at that time.';
        await log('late_close', message, capped.id, near);
        return { ok: true, outcome: 'late_close', message, shiftId: capped.id, clockedIn: false };
      }
    }
    const tz = (open?.locationId && warehouses.find((w) => w.id === open.locationId)?.timezone) || near?.warehouse.timezone || warehouses[0]?.timezone || timezone;
    const workDate = open?.workDate ?? localDate(at, tz);
    const events = await dayEventsTx(tx, tenantId, userId, workDate);
    const d = decideClock({ kind: input.kind, fix: input.fix, settings, warehouses, open, events, zone });
    // A late signal must not change a pay period that is already approved.
    const lockedDay = d.action === 'open' ? localDate(at, d.warehouse.timezone) : (d.action === 'close' || d.action === 'returned') && open ? open.workDate : null;
    if (lockedDay && (await isLocked(tx, tenantId, lockedDay))) {
      const message = 'That day’s pay period is already approved, so this signal was not used. Ask your manager to fix your hours.';
      await log('period_locked', message, open?.id ?? null, near);
      return { ok: false, outcome: 'period_locked', message, shiftId: open?.id ?? null, clockedIn: !!open };
    }

    const acc = input.fix?.accuracyM == null ? null : Math.round(input.fix.accuracyM);
    const lat = input.fix?.lat ?? null;
    const lng = input.fix?.lng ?? null;
    const dist = near?.distanceM ?? null;
    const source = input.kind === 'enter' || input.kind === 'exit' ? 'geofence' : 'switch';

    if (d.action === 'open') {
      const [s] = await tx.insert(timeShifts).values({
        tenantId, userId, locationId: d.warehouse.id, workDate: localDate(at, d.warehouse.timezone), startedAt: at, startSource: source,
        scheduled: d.scheduled, flags: d.flags, status: 'open', startLat: lat, startLng: lng, startAccuracyM: acc, startDistanceM: dist,
      }).returning({ id: timeShifts.id });
      await audit(tx, tenantId, actor, shiftEntity(s!.id), 'payroll.clock_in', { source, warehouse: d.warehouse.name, distanceM: d.distanceM, flags: d.flags });
      await log('clocked_in', d.message, s!.id, near);
      return { ok: true, outcome: 'clocked_in', message: d.message, shiftId: s!.id, clockedIn: true };
    }
    if (d.action === 'close' && open) {
      const endedAt = at < open.startedAt ? open.startedAt : at;
      await tx.update(timeShifts).set({
        endedAt, status: 'closed', endSource: source, updatedAt: now, endLat: lat, endLng: lng, endAccuracyM: acc, endDistanceM: dist,
        ...(d.flags.length ? { flags: sql`${timeShifts.flags} || array[${sql.join(d.flags.map((f) => sql`${f}`), sql`, `)}]::text[]` } : {}),
      }).where(and(eq(timeShifts.tenantId, tenantId), eq(timeShifts.id, open.id)));
      await audit(tx, tenantId, actor, shiftEntity(open.id), 'payroll.clock_out', { source, flags: d.flags });
      await log('clocked_out', d.message, open.id, near);
      return { ok: true, outcome: 'clocked_out', message: d.message, shiftId: open.id, clockedIn: false };
    }
    if (d.action === 'returned' && open) {
      await tx.update(timeShifts).set({ returnedAt: at, updatedAt: now }).where(and(eq(timeShifts.tenantId, tenantId), eq(timeShifts.id, open.id)));
      await log('returned', d.message, open.id, near);
      return { ok: true, outcome: 'returned', message: d.message, shiftId: open.id, clockedIn: true };
    }
    const outcome = 'outcome' in d ? d.outcome : 'none';
    await log(outcome, d.message, open?.id ?? null, near);
    return { ok: d.action !== 'reject', outcome, message: d.message, shiftId: open?.id ?? null, clockedIn: !!open };
  });
}

/**
 * Payroll turned off: anyone still on the clock is clocked out now (flagged), so no shift is left
 * open that nobody can close. Returns how many were closed.
 */
export function closeOpenShifts(db: Db, tenantId: string, actor: Actor, now = new Date()) {
  return withTenant(db, tenantId, async (tx) => {
    await payrollLock(tx, tenantId, 'shared');
    const closed = await tx.update(timeShifts)
      .set({ endedAt: now, status: 'closed', endSource: 'manager', flags: sql`array_append(${timeShifts.flags}, 'closed_payroll_off')`, updatedAt: now })
      .where(and(eq(timeShifts.tenantId, tenantId), eq(timeShifts.status, 'open'), sql`${timeShifts.startedAt} <= ${ts(now)}`))
      .returning({ id: timeShifts.id });
    for (const c of closed) await audit(tx, tenantId, actor, shiftEntity(c.id), 'payroll.closed_payroll_off', {});
    return closed.length;
  });
}

// --- views --------------------------------------------------------------------------------------

type ShiftView = {
  id: string; userId: string; workDate: string; startedAt: Date; endedAt: Date | null; startSource: string; endSource: string | null;
  locationId: string | null; locationName: string | null; status: string; flags: string[]; scheduled: boolean; returnedAt: Date | null; note: string | null;
  startDistanceM: number | null; endDistanceM: number | null;
};

async function shiftsTx(tx: Tx, tenantId: string, from: string, to: string, userIds?: string[]): Promise<ShiftView[]> {
  const rows = await tx
    .select({ s: timeShifts, locationName: locations.name })
    .from(timeShifts)
    .leftJoin(locations, and(eq(locations.tenantId, timeShifts.tenantId), eq(locations.id, timeShifts.locationId)))
    .where(and(
      eq(timeShifts.tenantId, tenantId), gte(timeShifts.workDate, from), lte(timeShifts.workDate, to),
      userIds ? inArray(timeShifts.userId, userIds.length ? userIds : ['-']) : undefined,
    ))
    .orderBy(asc(timeShifts.startedAt));
  return rows.map(({ s, locationName }) => ({
    id: s.id, userId: s.userId, workDate: s.workDate, startedAt: s.startedAt, endedAt: s.endedAt, startSource: s.startSource, endSource: s.endSource,
    locationId: s.locationId, locationName, status: s.status, flags: s.flags, scheduled: s.scheduled, returnedAt: s.returnedAt, note: s.note,
    startDistanceM: s.startDistanceM, endDistanceM: s.endDistanceM,
  }));
}

async function periodPay(tx: Tx, tenantId: string, settings: PayrollSettings, period: Period, userIds: string[] | undefined, now: Date) {
  const from = workweekStart(period.start, settings.weekStartsOn);
  const shifts = await shiftsTx(tx, tenantId, from < period.start ? from : period.start, period.end, userIds);
  const rates = await ratesTx(tx, tenantId, userIds);
  const events = await eventsWorkedTx(tx, tenantId, period.start, period.end, userIds);
  // Everyone active who logs hours is counted, so a salary is paid in a period with no shifts.
  const people = userIds ?? (await tx.select({ userId: memberships.userId }).from(memberships)
    .where(and(eq(memberships.tenantId, tenantId), eq(memberships.status, 'active'), inArray(memberships.role, FIELD)))).map((m) => m.userId);
  const reviews = await tx.select().from(payrollDayReviews).where(and(
    eq(payrollDayReviews.tenantId, tenantId), isNull(payrollDayReviews.supersededAt), gte(payrollDayReviews.workDate, period.start), lte(payrollDayReviews.workDate, period.end),
    userIds ? inArray(payrollDayReviews.userId, userIds.length ? userIds : ['-']) : undefined,
  ));
  const dayReviews = reviews.map((r) => ({ userId: r.userId, date: r.workDate, decision: r.decision as 'pay' | 'no_pay' }));
  const pay = computePayroll({ period, settings, shifts, rates, events, people, dayReviews, now });
  return { pay, shifts: shifts.filter((s) => s.workDate >= period.start), rates, reviews };
}

const periodOf = (settings: PayrollSettings, date: string, offset: number) => {
  let p = periodFor(date, settings);
  for (let i = 0; i < Math.abs(offset); i++) p = offset < 0 ? previousPeriod(p, settings) : nextPeriod(p, settings);
  return p;
};

/** The coach's Hours screen: on the clock or not, this pay period's shifts, totals and (if shown) pay. */
export function coachHours(db: Db, tenantId: string, userId: string, opts: { offset?: number; now?: Date } = {}) {
  const now = opts.now ?? new Date();
  return withTenant(db, tenantId, async (tx) => {
    const { payroll: settings, timezone, currency } = await prefsTx(tx, tenantId);
    await closeOverdueTx(tx, tenantId, settings, now);
    const warehouses = await warehousesTx(tx, tenantId, settings);
    const today = localDate(now, warehouses[0]?.timezone ?? timezone);
    const offset = Math.max(-26, Math.min(0, opts.offset ?? 0));
    const period = periodOf(settings, today, offset);
    const { pay, shifts } = await periodPay(tx, tenantId, settings, period, [userId], now);
    const mine = pay[0];
    const [open] = shifts.filter((s) => s.status === 'open').length ? shifts.filter((s) => s.status === 'open') : (await shiftsTx(tx, tenantId, '1970-01-01', '9999-12-31', [userId])).filter((s) => s.status === 'open');
    const todays = await dayEventsTx(tx, tenantId, userId, today);
    const devices = await tx.select({ id: coachDevices.id, platform: coachDevices.platform, label: coachDevices.label, permission: coachDevices.permission, lastSeenAt: coachDevices.lastSeenAt, createdAt: coachDevices.createdAt })
      .from(coachDevices).where(and(eq(coachDevices.tenantId, tenantId), eq(coachDevices.userId, userId), isNull(coachDevices.revokedAt))).orderBy(desc(coachDevices.createdAt));
    const approved = await approvalOf(tx, tenantId, period);
    const byShift = new Map((mine?.shifts ?? []).map((s) => [s.id, s]));
    const days = [...new Set(shifts.map((s) => s.workDate))].sort().reverse().map((date) => ({
      date,
      shifts: shifts.filter((s) => s.workDate === date).map((s) => ({ ...s, minutes: byShift.get(s.id)?.minutes ?? 0, overtimeMinutes: byShift.get(s.id)?.overtimeMinutes ?? 0 })),
    }));
    return {
      enabled: settings.enabled,
      currency,
      rules: { autoClockIn: settings.autoClockIn, clockOut: settings.clockOut, manualClockOut: settings.manualClockOut, showPay: settings.showPayToCoach },
      open: open ? { id: open.id, startedAt: open.startedAt, locationName: open.locationName, startSource: open.startSource, returnedAt: open.returnedAt } : null,
      today: { date: today, events: todays.length, pending: todays.filter((e) => !e.closedOut).length },
      period: { ...period, offset, approved: !!approved },
      totals: { minutes: mine?.minutes ?? 0, regularMinutes: mine?.regularMinutes ?? 0, overtimeMinutes: mine?.overtimeMinutes ?? 0, days: mine?.days ?? 0, events: mine?.events ?? 0 },
      pay: settings.showPayToCoach && mine ? { totalCents: mine.totalCents, payType: mine.payType, rateCents: mine.rateCents, missingRate: mine.missingRate, heldCents: mine.heldCents } : null,
      shortDays: (mine?.shortDays ?? []).map((d) => ({ date: d.date, minutes: d.minutes, decision: d.decision })),
      days,
      devices,
      warehouses: warehouses.map((w) => ({ id: w.id, name: w.name })),
    };
  });
}

export type CoachHours = Awaited<ReturnType<typeof coachHours>>;

/** What the phone app needs to watch: the warehouse zones (empty when payroll is off) and the clock state. */
export function coachAppConfig(db: Db, tenantId: string, userId: string, now = new Date()) {
  return withTenant(db, tenantId, async (tx) => {
    const { payroll: settings } = await prefsTx(tx, tenantId);
    await closeOverdueTx(tx, tenantId, settings, now);
    const warehouses = settings.enabled && settings.autoClockIn !== 'off' ? await warehousesTx(tx, tenantId, settings) : [];
    const [open] = await tx.select({ id: timeShifts.id, startedAt: timeShifts.startedAt }).from(timeShifts)
      .where(and(eq(timeShifts.tenantId, tenantId), eq(timeShifts.userId, userId), eq(timeShifts.status, 'open'))).limit(1);
    return {
      enabled: settings.enabled,
      autoClockIn: settings.autoClockIn,
      // Geofences watch both ways: clocking out needs the exit after the last event (or the return).
      regions: warehouses.map((w) => ({ id: w.id, name: w.name, latitude: w.lat, longitude: w.lng, radius: w.radiusM })),
      clockedIn: open ? { shiftId: open.id, since: open.startedAt } : null,
    };
  });
}

// --- the manager --------------------------------------------------------------------------------

/** Timesheets for a pay period: everyone who logs hours, their totals and pay, who is on the clock now. */
export function payrollOverview(db: Db, tenantId: string, opts: { offset?: number; now?: Date } = {}) {
  const now = opts.now ?? new Date();
  return withTenant(db, tenantId, async (tx) => {
    const { payroll: settings, timezone, currency } = await prefsTx(tx, tenantId);
    await closeOverdueTx(tx, tenantId, settings, now);
    const warehouses = await warehousesTx(tx, tenantId, settings);
    const today = localDate(now, warehouses[0]?.timezone ?? timezone);
    const offset = Math.max(-104, Math.min(4, opts.offset ?? 0));
    const period = periodOf(settings, today, offset);
    const members = await tx
      .select({ userId: memberships.userId, role: memberships.role, status: memberships.status, title: memberships.title, name: users.name, email: users.email, image: users.image })
      .from(memberships).innerJoin(users, eq(users.id, memberships.userId))
      .where(and(eq(memberships.tenantId, tenantId), inArray(memberships.role, FIELD)))
      .orderBy(asc(users.name));
    const { pay, shifts, rates, reviews } = await periodPay(tx, tenantId, settings, period, undefined, now);
    const deciders = [...new Set(reviews.map((r) => r.decidedByUserId).filter((x): x is string => !!x))];
    const deciderNames = new Map((deciders.length ? await tx.select({ id: users.id, name: users.name }).from(users).where(inArray(users.id, deciders)) : []).map((u) => [u.id, u.name]));
    const dayReviews = reviews.map((r) => ({ userId: r.userId, date: r.workDate, decision: r.decision, note: r.note, decidedAt: r.decidedAt, decidedBy: r.decidedByUserId ? deciderNames.get(r.decidedByUserId) ?? 'Former member' : null }));
    // People with shifts who are no longer coach / crew still appear (their hours are owed).
    const extra = pay.map((p) => p.userId).filter((id) => !members.some((m) => m.userId === id));
    const others = extra.length
      ? await tx.select({ userId: users.id, name: users.name, email: users.email, image: users.image }).from(users).where(inArray(users.id, extra))
      : [];
    const approved = await approvalOf(tx, tenantId, period);
    const approvals = (await tx.select({ id: payrollPeriods.id }).from(payrollPeriods)
      .where(and(eq(payrollPeriods.tenantId, tenantId), eq(payrollPeriods.startsOn, period.start), eq(payrollPeriods.endsOn, period.end)))).length;
    const openNow = (await tx
      .select({ id: timeShifts.id, userId: timeShifts.userId, startedAt: timeShifts.startedAt, locationName: locations.name, returnedAt: timeShifts.returnedAt })
      .from(timeShifts).leftJoin(locations, and(eq(locations.tenantId, timeShifts.tenantId), eq(locations.id, timeShifts.locationId)))
      .where(and(eq(timeShifts.tenantId, tenantId), eq(timeShifts.status, 'open'))));
    const devices = await tx.select({ id: coachDevices.id, userId: coachDevices.userId, platform: coachDevices.platform, permission: coachDevices.permission, lastSeenAt: coachDevices.lastSeenAt })
      .from(coachDevices).where(and(eq(coachDevices.tenantId, tenantId), isNull(coachDevices.revokedAt)));
    const people = [
      ...members.map((m) => ({ ...m, current: true })),
      ...others.map((o) => ({ ...o, role: 'former', status: 'disabled', title: null, current: false })),
    ].map((m) => {
      const p = pay.find((x) => x.userId === m.userId) ?? null;
      const mine = shifts.filter((s) => s.userId === m.userId);
      const rate = [...rates].filter((r) => r.userId === m.userId).sort((a, b) => b.effectiveFrom.localeCompare(a.effectiveFrom));
      return {
        ...m,
        pay: p,
        shiftCount: mine.length,
        flagged: mine.filter((s) => s.flags.some((f) => f !== 'edited' && f !== 'added_by_manager')).length,
        open: openNow.find((o) => o.userId === m.userId) ?? null,
        rates: rate,
        device: devices.find((d) => d.userId === m.userId) ?? null,
      };
    });
    const totals = people.reduce((t, p) => ({ minutes: t.minutes + (p.pay?.minutes ?? 0), overtimeMinutes: t.overtimeMinutes + (p.pay?.overtimeMinutes ?? 0), cents: t.cents + (p.pay?.totalCents ?? 0) }), { minutes: 0, overtimeMinutes: 0, cents: 0 });
    return {
      settings, currency, today,
      period: { ...period, offset, approvals, approved: approved ? { at: approved.approvedAt, byUserId: approved.approvedByUserId, exportedAt: approved.exportedAt } : null },
      people, shifts, totals, dayReviews,
      shortDaysPending: pay.reduce((n, p) => n + p.shortDays.filter((d) => d.decision === 'pending').length, 0),
      openInPeriod: shifts.filter((s) => s.status === 'open').length,
      warehouses: warehouses.map((w) => ({ id: w.id, name: w.name, radiusM: w.radiusM })),
      locationsWithoutPin: (await tx.select({ name: locations.name }).from(locations).where(and(eq(locations.tenantId, tenantId), eq(locations.isActive, true), or(isNull(locations.lat), isNull(locations.lng))))).map((l) => l.name),
    };
  });
}

export type PayrollOverview = Awaited<ReturnType<typeof payrollOverview>>;

/** One shift's trail: the clock signals behind it and every change with its reason. */
export function shiftHistory(db: Db, tenantId: string, shiftId: string) {
  return withTenant(db, tenantId, async (tx) => {
    const events = await tx.select().from(timeClockEvents).where(and(eq(timeClockEvents.tenantId, tenantId), eq(timeClockEvents.shiftId, shiftId))).orderBy(asc(timeClockEvents.happenedAt));
    const changes = await tx
      .select({ at: auditLog.at, action: auditLog.action, changes: auditLog.changes, actorType: auditLog.actorType, name: users.name })
      .from(auditLog).leftJoin(users, eq(users.id, auditLog.actorUserId))
      .where(and(eq(auditLog.tenantId, tenantId), eq(auditLog.entityType, 'time_shift'), eq(auditLog.entityId, shiftId)))
      .orderBy(asc(auditLog.at));
    return { events, changes };
  });
}

export type ShiftEdit = { startedAt: Date; endedAt: Date | null; locationId: string | null; note?: string | null };

function checkTimes(e: ShiftEdit, now: Date) {
  if (e.endedAt && e.endedAt < e.startedAt) throw new OrgError('The end is before the start.', 'invalid');
  if (e.startedAt > now || (e.endedAt && e.endedAt > new Date(now.getTime() + 60_000))) throw new OrgError('A shift cannot be in the future.', 'invalid');
  if (e.endedAt && e.endedAt.getTime() - e.startedAt.getTime() > 24 * 3600_000) throw new OrgError('A shift can be at most 24 hours. Split it into two.', 'invalid');
}

async function assertNoOverlap(tx: Tx, tenantId: string, userId: string, e: ShiftEdit, exceptId: string | null, now: Date) {
  const end = e.endedAt ?? now;
  const [clash] = await tx.select({ id: timeShifts.id }).from(timeShifts).where(and(
    eq(timeShifts.tenantId, tenantId), eq(timeShifts.userId, userId), exceptId ? ne(timeShifts.id, exceptId) : undefined,
    sql`${timeShifts.startedAt} < ${ts(end)} and coalesce(${timeShifts.endedAt}, ${ts(now)}) > ${ts(e.startedAt)}`,
  )).limit(1);
  if (clash) throw new OrgError('That overlaps another shift for this person.', 'conflict');
}

async function locationTz(tx: Tx, tenantId: string, locationId: string | null, fallback: string) {
  if (!locationId) return fallback;
  const [l] = await tx.select({ tz: locations.timezone }).from(locations).where(and(eq(locations.tenantId, tenantId), eq(locations.id, locationId))).limit(1);
  if (!l) throw new OrgError('Pick one of your locations.', 'invalid');
  return l.tz;
}

const reasonOf = (r: string) => {
  const t = r.trim();
  if (t.length < 3) throw new OrgError('Say why (the coach and the history will show it).', 'invalid');
  return t.slice(0, 500);
};
const snap = (s: TimeShiftRow) => ({ startedAt: s.startedAt, endedAt: s.endedAt, locationId: s.locationId, status: s.status, note: s.note });

/** A manager fixes a shift (a missed clock-out, a wrong time). Approved periods are locked. */
export function editShift(db: Db, tenantId: string, actor: Actor, shiftId: string, edit: ShiftEdit, reason: string, now = new Date()) {
  return withTenant(db, tenantId, async (tx) => {
    const why = reasonOf(reason);
    await payrollLock(tx, tenantId, 'shared');
    const [s] = await tx.select().from(timeShifts).where(and(eq(timeShifts.tenantId, tenantId), eq(timeShifts.id, shiftId))).limit(1).for('update');
    if (!s) throw new OrgError('Shift not found.', 'not_found');
    if (s.status === 'approved') throw new OrgError('That shift is in an approved pay period. Reopen the period first.', 'conflict');
    checkTimes(edit, now);
    const { timezone } = await prefsTx(tx, tenantId);
    const workDate = localDate(edit.startedAt, await locationTz(tx, tenantId, edit.locationId, timezone));
    await assertNotLocked(tx, tenantId, s.workDate);
    await assertNotLocked(tx, tenantId, workDate);
    await assertNoOverlap(tx, tenantId, s.userId, edit, s.id, now);
    const closing = !!edit.endedAt;
    const [after] = await tx.update(timeShifts).set({
      startedAt: edit.startedAt, endedAt: edit.endedAt, locationId: edit.locationId, workDate, note: edit.note === undefined ? s.note : edit.note,
      status: closing ? 'closed' : 'open', endSource: closing ? (s.endedAt && +s.endedAt === +edit.endedAt! ? s.endSource : 'manager') : null,
      flags: s.flags.includes('edited') ? s.flags : [...s.flags, 'edited'], updatedAt: now,
    }).where(and(eq(timeShifts.tenantId, tenantId), eq(timeShifts.id, s.id))).returning();
    await audit(tx, tenantId, actor, shiftEntity(s.id), 'payroll.shift_edited', { reason: why, before: snap(s), after: snap(after!) });
    return after!;
  });
}

/** A manager adds a shift the phone did not log. */
export function addShift(db: Db, tenantId: string, actor: Actor, userId: string, edit: ShiftEdit & { endedAt: Date }, reason: string, now = new Date()) {
  return withTenant(db, tenantId, async (tx) => {
    const why = reasonOf(reason);
    await payrollLock(tx, tenantId, 'shared');
    const [m] = await tx.select({ role: memberships.role }).from(memberships).where(and(eq(memberships.tenantId, tenantId), eq(memberships.userId, userId))).limit(1);
    if (!m) throw new OrgError('That person is not in this workspace.', 'not_found');
    checkTimes(edit, now);
    const { timezone } = await prefsTx(tx, tenantId);
    const workDate = localDate(edit.startedAt, await locationTz(tx, tenantId, edit.locationId, timezone));
    await assertNotLocked(tx, tenantId, workDate);
    await assertNoOverlap(tx, tenantId, userId, edit, null, now);
    const [s] = await tx.insert(timeShifts).values({
      tenantId, userId, locationId: edit.locationId, workDate, startedAt: edit.startedAt, endedAt: edit.endedAt, startSource: 'manager', endSource: 'manager',
      status: 'closed', flags: ['added_by_manager'], note: edit.note ?? null, scheduled: (await dayEventsTx(tx, tenantId, userId, workDate)).length > 0,
    }).returning();
    await audit(tx, tenantId, actor, shiftEntity(s!.id), 'payroll.shift_added', { reason: why, userId, after: snap(s!) });
    return s!;
  });
}

export function deleteShift(db: Db, tenantId: string, actor: Actor, shiftId: string, reason: string) {
  return withTenant(db, tenantId, async (tx) => {
    const why = reasonOf(reason);
    await payrollLock(tx, tenantId, 'shared');
    const [s] = await tx.select().from(timeShifts).where(and(eq(timeShifts.tenantId, tenantId), eq(timeShifts.id, shiftId))).limit(1).for('update');
    if (!s) throw new OrgError('Shift not found.', 'not_found');
    if (s.status === 'approved') throw new OrgError('That shift is in an approved pay period. Reopen the period first.', 'conflict');
    await assertNotLocked(tx, tenantId, s.workDate);
    await tx.update(timeClockEvents).set({ shiftId: null }).where(and(eq(timeClockEvents.tenantId, tenantId), eq(timeClockEvents.shiftId, s.id)));
    await tx.delete(timeShifts).where(and(eq(timeShifts.tenantId, tenantId), eq(timeShifts.id, s.id)));
    await audit(tx, tenantId, actor, shiftEntity(s.id), 'payroll.shift_deleted', { reason: why, userId: s.userId, before: snap(s) });
  });
}

/** A person's rates in force on any day of the period (what they were paid on). */
const ratesInPeriod = (rates: readonly (PayRate & { id: string })[], userId: string, period: Period) => {
  const mine = rates.filter((r) => r.userId === userId).sort((a, b) => a.effectiveFrom.localeCompare(b.effectiveFrom));
  return mine.filter((r, i) => r.effectiveFrom <= period.end && !(mine[i + 1] && mine[i + 1]!.effectiveFrom <= period.start))
    .map((r) => ({ id: r.id, payType: r.payType, rateCents: r.rateCents, overtimeExempt: r.overtimeExempt, effectiveFrom: r.effectiveFrom }));
};

const hasPay = (p: PersonPay) => p.minutes > 0 || p.totalCents > 0 || p.missingRate || p.events > 0;

export type ApprovedPerson = Omit<PersonPay, 'shifts'> & { name: string; email: string; ratesUsed: ReturnType<typeof ratesInPeriod> };
export type ApprovalSnapshot = {
  version: 1;
  currency: string;
  settings: Pick<PayrollSettings, 'overtime' | 'roundingMinutes' | 'autoBreak' | 'weekStartsOn' | 'period'>;
  people: ApprovedPerson[];
  totalCents: number;
};

async function snapshotOf(tx: Tx, pay: PersonPay[], rates: readonly (PayRate & { id: string })[], period: Period, settings: PayrollSettings, currency: string): Promise<ApprovalSnapshot> {
  const rows = pay.filter(hasPay);
  const names = new Map((rows.length ? await tx.select({ id: users.id, name: users.name, email: users.email }).from(users).where(inArray(users.id, rows.map((p) => p.userId))) : []).map((u) => [u.id, u]));
  const people = rows.map(({ shifts: _shifts, ...p }) => ({ ...p, name: names.get(p.userId)?.name ?? '', email: names.get(p.userId)?.email ?? '', ratesUsed: ratesInPeriod(rates, p.userId, period) }));
  return {
    version: 1, currency,
    settings: { overtime: settings.overtime, roundingMinutes: settings.roundingMinutes, autoBreak: settings.autoBreak, weekStartsOn: settings.weekStartsOn, period: settings.period },
    people, totalCents: people.reduce((n, p) => n + p.totalCents, 0),
  };
}

/** Approve a pay period: every shift in it must be closed; it is then locked. */
export function approvePeriod(db: Db, tenantId: string, actor: Actor, period: Period, now = new Date()) {
  return withTenant(db, tenantId, async (tx) => {
    await payrollLock(tx, tenantId, 'exclusive');
    const { payroll: settings, timezone, currency } = await prefsTx(tx, tenantId);
    const p = periodFor(period.start, settings);
    if (p.start !== period.start || p.end !== period.end) throw new OrgError('That is not one of your pay periods. Reload the page.', 'invalid');
    const warehouses = await warehousesTx(tx, tenantId, settings);
    if (period.end >= localDate(now, warehouses[0]?.timezone ?? timezone)) throw new OrgError('Approve a pay period once it has ended.', 'invalid');
    await closeOverdueTx(tx, tenantId, settings, now);
    const [open] = await tx.select({ id: timeShifts.id }).from(timeShifts).where(and(eq(timeShifts.tenantId, tenantId), eq(timeShifts.status, 'open'), gte(timeShifts.workDate, p.start), lte(timeShifts.workDate, p.end))).limit(1);
    if (open) throw new OrgError('Someone is still clocked in for this period. Close their shift first.', 'conflict');
    if (await approvalOf(tx, tenantId, p)) throw new OrgError('This pay period is already approved.', 'conflict');
    const { pay, rates } = await periodPay(tx, tenantId, settings, p, undefined, now);
    const pending = pay.reduce((n, x) => n + x.shortDays.filter((d) => d.decision === 'pending').length, 0);
    if (pending) throw new OrgError(`Decide on ${pending} short day-rate day${pending === 1 ? '' : 's'} first (pay the day or not, with a note).`, 'conflict');
    const snapshot = await snapshotOf(tx, pay, rates, p, settings, currency);
    const [row] = await tx.insert(payrollPeriods).values({ tenantId, startsOn: p.start, endsOn: p.end, approvedByUserId: actor.userId ?? null, approvedAt: now, totals: snapshot })
      .onConflictDoNothing().returning({ id: payrollPeriods.id });
    if (!row) throw new OrgError('This pay period is already approved.', 'conflict');
    await tx.update(timeShifts).set({ status: 'approved', approvedByUserId: actor.userId ?? null, approvedAt: now, updatedAt: now })
      .where(and(eq(timeShifts.tenantId, tenantId), eq(timeShifts.status, 'closed'), gte(timeShifts.workDate, p.start), lte(timeShifts.workDate, p.end)));
    await audit(tx, tenantId, actor, { type: 'payroll_period', id: row.id }, 'payroll.period_approved', { start: p.start, end: p.end, people: snapshot.people.length, totalCents: snapshot.totalCents });
    return row;
  });
}

export function reopenPeriod(db: Db, tenantId: string, actor: Actor, period: Period, reason: string, now = new Date()) {
  return withTenant(db, tenantId, async (tx) => {
    const why = reasonOf(reason);
    await payrollLock(tx, tenantId, 'exclusive');
    // The approval stays on record (what was approved and paid), marked reopened.
    const [row] = await tx.update(payrollPeriods).set({ reopenedAt: now, reopenedByUserId: actor.userId ?? null, reopenReason: why })
      .where(and(eq(payrollPeriods.tenantId, tenantId), eq(payrollPeriods.startsOn, period.start), eq(payrollPeriods.endsOn, period.end), isNull(payrollPeriods.reopenedAt))).returning();
    if (!row) throw new OrgError('That pay period is not approved.', 'not_found');
    await tx.update(timeShifts).set({ status: 'closed', approvedByUserId: null, approvedAt: null, updatedAt: now })
      .where(and(eq(timeShifts.tenantId, tenantId), eq(timeShifts.status, 'approved'), gte(timeShifts.workDate, period.start), lte(timeShifts.workDate, period.end)));
    await audit(tx, tenantId, actor, { type: 'payroll_period', id: row.id }, 'payroll.period_reopened', { reason: why, start: period.start, end: period.end, wasExported: !!row.exportedAt });
  });
}

// --- short day-rate days ------------------------------------------------------------------------

/**
 * Pay (or not) a day-rate day shorter than the workspace minimum, with a note. A new decision for
 * the same day supersedes the old one, which stays on record. Not in an approved period.
 */
export function reviewShortDay(db: Db, tenantId: string, actor: Actor, userId: string, date: string, decision: 'pay' | 'no_pay', note: string, now = new Date()) {
  return withTenant(db, tenantId, async (tx) => {
    const why = reasonOf(note);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new OrgError('Unknown day.', 'invalid');
    await payrollLock(tx, tenantId, 'shared');
    const [m] = await tx.select({ id: memberships.id, role: memberships.role }).from(memberships).where(and(eq(memberships.tenantId, tenantId), eq(memberships.userId, userId))).limit(1);
    if (!m) throw new OrgError('That person is not in this workspace.', 'not_found');
    if (!FIELD.includes(m.role)) throw new OrgError('Short days are for coaches and crew.', 'invalid');
    await assertNotLocked(tx, tenantId, date);
    // Only a real short day-rate day can be decided: same rule the pay calculation uses.
    const { payroll: settings } = await prefsTx(tx, tenantId);
    const { pay } = await periodPay(tx, tenantId, settings, { start: date, end: date }, [userId], now);
    if (!pay.some((x) => x.userId === userId && x.shortDays.some((d) => d.date === date))) {
      throw new OrgError('That day is not a short day-rate day. Reload the page.', 'invalid');
    }
    const [old] = await tx.update(payrollDayReviews).set({ supersededAt: now })
      .where(and(eq(payrollDayReviews.tenantId, tenantId), eq(payrollDayReviews.userId, userId), eq(payrollDayReviews.workDate, date), isNull(payrollDayReviews.supersededAt)))
      .returning();
    const [r] = await tx.insert(payrollDayReviews).values({ tenantId, userId, workDate: date, decision, note: why, decidedByUserId: actor.userId ?? null, decidedAt: now }).returning();
    await audit(tx, tenantId, actor, memberEntity(m.id), 'payroll.short_day_reviewed', { date, decision, note: why, ...(old ? { was: old.decision } : {}) });
    return r!;
  });
}

/** Every decision on one short day, newest first (changes included). */
export function shortDayHistory(db: Db, tenantId: string, userId: string, date: string) {
  return withTenant(db, tenantId, async (tx) => {
    const rows = await tx.select({ r: payrollDayReviews, name: users.name }).from(payrollDayReviews).leftJoin(users, eq(users.id, payrollDayReviews.decidedByUserId))
      .where(and(eq(payrollDayReviews.tenantId, tenantId), eq(payrollDayReviews.userId, userId), eq(payrollDayReviews.workDate, date)))
      .orderBy(desc(payrollDayReviews.decidedAt));
    return rows.map(({ r, name }) => ({ id: r.id, decision: r.decision as 'pay' | 'no_pay', note: r.note, decidedAt: r.decidedAt, decidedBy: name, inForce: !r.supersededAt }));
  });
}

// --- pay rates ----------------------------------------------------------------------------------

/**
 * Set a person's pay from a date. The same date again replaces that rate: the old row is ended
 * (kept in the history), never overwritten. Refused if it would change an approved period.
 */
export function setPayRate(db: Db, tenantId: string, actor: Actor, userId: string, input: PayRateInput & { note?: string | null }, now = new Date()) {
  return withTenant(db, tenantId, async (tx) => {
    await payrollLock(tx, tenantId, 'shared');
    const [m] = await tx.select({ id: memberships.id, role: memberships.role }).from(memberships).where(and(eq(memberships.tenantId, tenantId), eq(memberships.userId, userId))).limit(1);
    if (!m) throw new OrgError('That person is not in this workspace.', 'not_found');
    if (!FIELD.includes(m.role)) throw new OrgError('Pay rates are for coaches and crew.', 'invalid');
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`rate:${tenantId}:${userId}`}))`);
    await assertRateWindowOpen(tx, tenantId, userId, input.effectiveFrom);
    const note = input.note?.trim().slice(0, 300) || null;
    const [old] = await tx.update(payrollPayRates).set({ endedAt: now, endedByUserId: actor.userId ?? null, endReason: 'replaced' })
      .where(and(eq(payrollPayRates.tenantId, tenantId), eq(payrollPayRates.userId, userId), eq(payrollPayRates.effectiveFrom, input.effectiveFrom), isNull(payrollPayRates.endedAt)))
      .returning();
    const [r] = await tx.insert(payrollPayRates).values({
      tenantId, userId, payType: input.payType, rateCents: input.rateCents, overtimeExempt: input.overtimeExempt, effectiveFrom: input.effectiveFrom, note, createdByUserId: actor.userId ?? null, createdAt: now,
    }).returning();
    if (old) await tx.update(payrollPayRates).set({ replacedById: r!.id }).where(and(eq(payrollPayRates.tenantId, tenantId), eq(payrollPayRates.id, old.id)));
    await audit(tx, tenantId, actor, memberEntity(m.id), 'payroll.rate_set', {
      payType: input.payType, rateCents: input.rateCents, overtimeExempt: input.overtimeExempt, effectiveFrom: input.effectiveFrom, note,
      ...(old ? { replaced: { id: old.id, payType: old.payType, rateCents: old.rateCents, overtimeExempt: old.overtimeExempt } } : {}),
    });
    return r!;
  });
}

/** Remove a rate: it is ended (kept in the history). Refused if it would change an approved period. */
export function deletePayRate(db: Db, tenantId: string, actor: Actor, rateId: string, now = new Date()) {
  return withTenant(db, tenantId, async (tx) => {
    await payrollLock(tx, tenantId, 'shared');
    const [r] = await tx.select().from(payrollPayRates).where(and(eq(payrollPayRates.tenantId, tenantId), eq(payrollPayRates.id, rateId), isNull(payrollPayRates.endedAt))).limit(1);
    if (!r) throw new OrgError('Rate not found.', 'not_found');
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`rate:${tenantId}:${r.userId}`}))`);
    await assertRateWindowOpen(tx, tenantId, r.userId, r.effectiveFrom);
    await tx.update(payrollPayRates).set({ endedAt: now, endedByUserId: actor.userId ?? null, endReason: 'removed' }).where(and(eq(payrollPayRates.tenantId, tenantId), eq(payrollPayRates.id, rateId)));
    await audit(tx, tenantId, actor, memberEntity(await membershipIdOf(tx, tenantId, r.userId)), 'payroll.rate_removed', { id: r.id, payType: r.payType, rateCents: r.rateCents, effectiveFrom: r.effectiveFrom });
  });
}

/** Every rate a person has had, in force or not, newest change first, with who set and who ended each. */
export function payRateHistory(db: Db, tenantId: string, userId: string) {
  return withTenant(db, tenantId, async (tx) => {
    const rows = await tx.select().from(payrollPayRates).where(and(eq(payrollPayRates.tenantId, tenantId), eq(payrollPayRates.userId, userId)))
      .orderBy(desc(payrollPayRates.createdAt), desc(payrollPayRates.effectiveFrom));
    const ids = [...new Set(rows.flatMap((r) => [r.createdByUserId, r.endedByUserId]).filter((x): x is string => !!x))];
    const names = new Map((ids.length ? await tx.select({ id: users.id, name: users.name }).from(users).where(inArray(users.id, ids)) : []).map((u) => [u.id, u.name]));
    return rows.map((r) => ({
      id: r.id, payType: r.payType as PayRate['payType'], rateCents: r.rateCents, overtimeExempt: r.overtimeExempt, effectiveFrom: r.effectiveFrom, note: r.note,
      createdAt: r.createdAt, createdBy: r.createdByUserId ? names.get(r.createdByUserId) ?? 'Former member' : null,
      endedAt: r.endedAt, endedBy: r.endedByUserId ? names.get(r.endedByUserId) ?? 'Former member' : null, endReason: r.endReason as 'replaced' | 'removed' | null,
      inForce: !r.endedAt,
    }));
  });
}

export type PayRateHistory = Awaited<ReturnType<typeof payRateHistory>>;

/** Every approval of a pay period (the one in force and any reopened), with the pay and rates it was approved on. */
export function periodApprovals(db: Db, tenantId: string, period: Period) {
  return withTenant(db, tenantId, async (tx) => {
    const rows = await tx.select().from(payrollPeriods)
      .where(and(eq(payrollPeriods.tenantId, tenantId), eq(payrollPeriods.startsOn, period.start), eq(payrollPeriods.endsOn, period.end)))
      .orderBy(desc(payrollPeriods.approvedAt));
    const ids = [...new Set(rows.flatMap((r) => [r.approvedByUserId, r.reopenedByUserId]).filter((x): x is string => !!x))];
    const names = new Map((ids.length ? await tx.select({ id: users.id, name: users.name }).from(users).where(inArray(users.id, ids)) : []).map((u) => [u.id, u.name]));
    return rows.map((r) => ({
      id: r.id, approvedAt: r.approvedAt, approvedBy: r.approvedByUserId ? names.get(r.approvedByUserId) ?? 'Former member' : null, exportedAt: r.exportedAt,
      reopenedAt: r.reopenedAt, reopenedBy: r.reopenedByUserId ? names.get(r.reopenedByUserId) ?? 'Former member' : null, reopenReason: r.reopenReason,
      snapshot: r.totals as ApprovalSnapshot,
    }));
  });
}

export type PeriodApprovals = Awaited<ReturnType<typeof periodApprovals>>;

// --- export -------------------------------------------------------------------------------------

const csvCell = (v: unknown) => {
  const s = v == null ? '' : String(v);
  // Spreadsheet formula injection: a cell starting with = + - @ is read as a formula.
  const safe = /^[=+\-@\t\r]/.test(s) && !/^-?\d+(\.\d+)?$/.test(s) ? `'${s}` : s;
  return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
};
const csv = (rows: unknown[][]) => rows.map((r) => r.map(csvCell).join(',')).join('\r\n') + '\r\n';
const amount = (cents: number) => (cents / 100).toFixed(2);

/** CSV for whatever pays the coaches: one row per person (summary) or per shift. */
export function exportPayroll(db: Db, tenantId: string, actor: Actor, period: Period, kind: 'summary' | 'shifts', now = new Date()) {
  return withTenant(db, tenantId, async (tx) => {
    const { payroll: settings, timezone } = await prefsTx(tx, tenantId);
    const real = /^\d{4}-\d{2}-\d{2}$/.test(period.start) && /^\d{4}-\d{2}-\d{2}$/.test(period.end) ? periodFor(period.start, settings) : null;
    if (!real || real.start !== period.start || real.end !== period.end) throw new OrgError('That is not one of your pay periods. Reload the page.', 'invalid');
    const approved = await approvalOf(tx, tenantId, period);
    if (settings.requireApproval && !approved) throw new OrgError('Approve the pay period before exporting it (Payroll settings can turn this off).', 'conflict');
    const { pay: live, shifts } = await periodPay(tx, tenantId, settings, period, undefined, now);
    // An approved period exports exactly what was approved (its people, pay and rates).
    const snapshot = approved ? (approved.totals as ApprovalSnapshot) : null;
    const pay: Omit<PersonPay, 'shifts'>[] = snapshot?.version === 1 ? snapshot.people : live.filter(hasPay);
    const ids = [...new Set([...pay.map((p) => p.userId), ...shifts.map((s) => s.userId)])];
    const names = new Map((ids.length ? await tx.select({ id: users.id, name: users.name, email: users.email }).from(users).where(inArray(users.id, ids)) : []).map((u) => [u.id, u]));
    for (const p of snapshot?.people ?? []) names.set(p.userId, { id: p.userId, name: p.name, email: p.email });
    const time = (d: Date | null, tz: string) => (d ? new Intl.DateTimeFormat('en-US', { timeZone: tz, hour: '2-digit', minute: '2-digit', hour12: false }).format(d) : '');
    let body: string;
    if (kind === 'summary') {
      body = csv([
        ['Period start', 'Period end', 'Name', 'Email', 'Pay type', 'Rate', 'Days', 'Events', 'Regular hours', 'Overtime hours', 'Total hours', 'Regular pay', 'Overtime pay', 'Other pay', 'Total pay', 'Missing rate', 'Short days not paid'],
        ...pay.map((p) => [
          period.start, period.end, names.get(p.userId)?.name ?? '', names.get(p.userId)?.email ?? '', p.payType ? PAY_TYPE_LABELS[p.payType].label : '', p.rateCents == null ? '' : amount(p.rateCents),
          p.days, p.events, decimalHours(p.regularMinutes), decimalHours(p.overtimeMinutes), decimalHours(p.minutes), amount(p.regularCents), amount(p.overtimeCents), amount(p.otherCents), amount(p.totalCents), p.missingRate ? 'yes' : '',
          (p.shortDays ?? []).filter((d) => d.decision !== 'pay').map((d) => `${d.date} (${d.decision === 'pending' ? 'waiting' : 'not paid'})`).join('; '),
        ]),
      ]);
    } else {
      const per = new Map(live.flatMap((p) => p.shifts.map((s) => [s.id, s] as const)));
      const tzOf = new Map((await tx.select({ id: locations.id, tz: locations.timezone }).from(locations).where(eq(locations.tenantId, tenantId))).map((l) => [l.id, l.tz]));
      body = csv([
        ['Date', 'Name', 'Email', 'Warehouse', 'Clock in', 'Clock out date', 'Clock out', 'Paid hours', 'Overtime hours', 'Clock in by', 'Clock out by', 'Status', 'Flags', 'Note'],
        ...shifts.map((s) => {
          const tz = (s.locationId && tzOf.get(s.locationId)) || timezone;
          const x = per.get(s.id);
          return [s.workDate, names.get(s.userId)?.name ?? '', names.get(s.userId)?.email ?? '', s.locationName ?? '', time(s.startedAt, tz), s.endedAt ? localDate(s.endedAt, tz) : '', time(s.endedAt, tz), decimalHours(x?.minutes ?? 0), decimalHours(x?.overtimeMinutes ?? 0), s.startSource, s.endSource ?? '', s.status, s.flags.join(' '), s.note ?? ''];
        }),
      ]);
    }
    if (approved) await tx.update(payrollPeriods).set({ exportedAt: now }).where(and(eq(payrollPeriods.tenantId, tenantId), eq(payrollPeriods.id, approved.id)));
    await audit(tx, tenantId, actor, { type: 'payroll_period', id: approved?.id ?? '00000000-0000-0000-0000-000000000000' }, 'payroll.exported', { kind, start: period.start, end: period.end });
    return { filename: `payroll-${kind}-${period.start}-to-${period.end}.csv`, body };
  });
}

// --- the phone app ------------------------------------------------------------------------------

/** Pair a phone with the coach app (from the signed-in portal inside the app). The token is shown once. */
export function registerCoachDevice(db: Db, tenantId: string, actor: Actor & { userId: string }, input: { platform: 'ios' | 'android'; label?: string | null; appVersion?: string | null }) {
  return withTenant(db, tenantId, async (tx) => {
    const [m] = await tx.select({ id: memberships.id, role: memberships.role }).from(memberships).where(and(eq(memberships.tenantId, tenantId), eq(memberships.userId, actor.userId), eq(memberships.status, 'active'))).limit(1);
    if (!m || !FIELD.includes(m.role)) throw new OrgError('The coach app is for coaches and crew.', 'forbidden');
    const token = randomBytes(32).toString('base64url');
    // Pairing the same phone again (same platform and name) replaces its old token; another phone stays paired.
    const label = input.label?.slice(0, 80) ?? null;
    await tx.update(coachDevices).set({ revokedAt: new Date() }).where(and(
      eq(coachDevices.tenantId, tenantId), eq(coachDevices.userId, actor.userId), isNull(coachDevices.revokedAt), eq(coachDevices.platform, input.platform),
      label ? eq(coachDevices.label, label) : isNull(coachDevices.label),
    ));
    const [d] = await tx.insert(coachDevices).values({ tenantId, userId: actor.userId, tokenHash: sha256Hex(token), platform: input.platform, label, appVersion: input.appVersion?.slice(0, 40) ?? null, lastSeenAt: new Date() }).returning({ id: coachDevices.id });
    await audit(tx, tenantId, actor, memberEntity(m.id), 'payroll.device_paired', { platform: input.platform, label: input.label ?? null });
    return { deviceId: d!.id, token };
  });
}

export function revokeCoachDevice(db: Db, tenantId: string, actor: Actor, deviceId: string, ownerUserId?: string) {
  return withTenant(db, tenantId, async (tx) => {
    const [d] = await tx.update(coachDevices).set({ revokedAt: new Date() })
      .where(and(eq(coachDevices.tenantId, tenantId), eq(coachDevices.id, deviceId), isNull(coachDevices.revokedAt), ownerUserId ? eq(coachDevices.userId, ownerUserId) : undefined))
      .returning({ userId: coachDevices.userId });
    if (!d) throw new OrgError('That phone is not paired.', 'not_found');
    await audit(tx, tenantId, actor, memberEntity(await membershipIdOf(tx, tenantId, d.userId)), 'payroll.device_removed', { deviceId });
  });
}

/** The phone app's token → whose phone it is (no session: the app may be running in the background). */
export async function resolveCoachDevice(db: Db, token: string): Promise<{ tenantId: string; deviceId: string; userId: string; role: string } | null> {
  if (!/^[A-Za-z0-9_-]{40,64}$/.test(token)) return null;
  const rows = await db.execute<{ tenant_id: string; device_id: string; user_id: string; role: string }>(sql`select * from app_coach_device_by_token(${sha256Hex(token)})`);
  const r = [...rows][0];
  return r && FIELD.includes(r.role) ? { tenantId: r.tenant_id, deviceId: r.device_id, userId: r.user_id, role: r.role } : null;
}

export function touchCoachDevice(db: Db, tenantId: string, deviceId: string, info: { permission?: string | null; appVersion?: string | null }) {
  return withTenant(db, tenantId, (tx) =>
    tx.update(coachDevices).set({
      lastSeenAt: new Date(),
      ...(info.permission ? { permission: info.permission.slice(0, 20) } : {}),
      ...(info.appVersion ? { appVersion: info.appVersion.slice(0, 40) } : {}),
    }).where(and(eq(coachDevices.tenantId, tenantId), eq(coachDevices.id, deviceId))),
  );
}
