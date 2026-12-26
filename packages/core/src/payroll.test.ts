import { describe, expect, it } from 'vitest';
import {
  computePayroll, decideClock, DEFAULT_PAYROLL_SETTINGS, nearestWarehouse, nextPeriod, paidMinutes, periodFor, previousPeriod, workweekStart,
  type PayrollSettings, type PayShift, type Warehouse,
} from './payroll';

const S = (over: Partial<PayrollSettings> = {}): PayrollSettings => ({ ...DEFAULT_PAYROLL_SETTINGS, enabled: true, ...over });
const at = (iso: string) => new Date(iso);
const shift = (id: string, workDate: string, from: string, to: string | null, userId = 'u1'): PayShift => ({
  id, userId, workDate, startedAt: at(`${workDate}T${from}:00Z`), endedAt: to ? at(`${workDate}T${to}:00Z`) : null,
});

describe('pay periods', () => {
  it('weekly follows the work week start', () => {
    expect(periodFor('2026-12-23', { ...S(), period: 'weekly', weekStartsOn: 'sunday' })).toEqual({ start: '2026-12-20', end: '2026-12-26' });
    expect(periodFor('2026-12-23', { ...S(), period: 'weekly', weekStartsOn: 'monday' })).toEqual({ start: '2026-12-21', end: '2026-12-27' });
    expect(workweekStart('2026-12-20', 'sunday')).toBe('2026-12-20');
  });
  it('biweekly counts from the anchor, before and after it', () => {
    const s = { ...S(), period: 'biweekly' as const, periodAnchor: '2026-01-04' };
    expect(periodFor('2026-01-04', s)).toEqual({ start: '2026-01-04', end: '2026-01-17' });
    expect(periodFor('2026-01-18', s)).toEqual({ start: '2026-01-18', end: '2026-01-31' });
    expect(periodFor('2026-01-03', s)).toEqual({ start: '2025-12-21', end: '2026-01-03' });
    const p = periodFor('2026-12-23', s);
    expect(nextPeriod(previousPeriod(p, s), s)).toEqual(p);
  });
  it('semimonthly and monthly end on the right day (leap years too)', () => {
    expect(periodFor('2028-02-20', { ...S(), period: 'semimonthly' })).toEqual({ start: '2028-02-16', end: '2028-02-29' });
    expect(periodFor('2026-02-15', { ...S(), period: 'semimonthly' })).toEqual({ start: '2026-02-01', end: '2026-02-15' });
    expect(periodFor('2026-12-31', { ...S(), period: 'monthly' })).toEqual({ start: '2026-12-01', end: '2026-12-31' });
  });
});

describe('paid minutes', () => {
  it('takes the automatic break off long shifts and rounds', () => {
    const s = { startedAt: at('2026-12-21T08:03:00Z'), endedAt: at('2026-12-21T17:01:00Z') }; // 538 min
    expect(paidMinutes(s, S())).toBe(538);
    expect(paidMinutes(s, S({ autoBreak: { afterHours: 6, minutes: 30 } }))).toBe(508);
    expect(paidMinutes(s, S({ roundingMinutes: 15 }))).toBe(540);
    expect(paidMinutes({ startedAt: at('2026-12-21T08:00:00Z'), endedAt: null }, S(), at('2026-12-21T09:30:00Z'))).toBe(90);
  });
});

describe('payroll totals', () => {
  const period = { start: '2026-12-20', end: '2026-12-26' };
  const hourly = { userId: 'u1', payType: 'hourly' as const, rateCents: 2000, overtimeExempt: false, effectiveFrom: '2026-01-01' };

  it('pays weekly overtime at 1.5x over 40 hours', () => {
    // 5 × 9h = 45h → 40 regular + 5 overtime
    const shifts = ['21', '22', '23', '24', '25'].map((d) => shift(d, `2026-12-${d}`, '08:00', '17:00'));
    const [p] = computePayroll({ period, settings: S({ period: 'weekly' }), shifts, rates: [hourly], events: [] });
    expect(p!.regularMinutes).toBe(40 * 60);
    expect(p!.overtimeMinutes).toBe(5 * 60);
    expect(p!.regularCents).toBe(80_000);
    expect(p!.overtimeCents).toBe(15_000);
    expect(p!.totalCents).toBe(95_000);
    expect(p!.shifts.at(-1)!.overtimeMinutes).toBe(300);
  });

  it('counts hours earlier in the work week (previous period) towards overtime', () => {
    const s = S({ period: 'semimonthly' });
    const p16 = { start: '2026-12-16', end: '2026-12-31' };
    // Week Sun 13 – Sat 19: 3 × 12h before the 16th (36h), then 2 × 8h on the 16th/17th → 12h overtime in this period.
    const shifts = [shift('a', '2026-12-13', '06:00', '18:00'), shift('b', '2026-12-14', '06:00', '18:00'), shift('c', '2026-12-15', '06:00', '18:00'), shift('d', '2026-12-16', '08:00', '16:00'), shift('e', '2026-12-17', '08:00', '16:00')];
    const [p] = computePayroll({ period: p16, settings: s, shifts, rates: [hourly], events: [] });
    expect(p!.minutes).toBe(16 * 60);
    expect(p!.overtimeMinutes).toBe(12 * 60);
    expect(p!.shifts.map((x) => x.id)).toEqual(['d', 'e']);
  });

  it('daily overtime when set, exempt coaches and switched-off overtime get none', () => {
    const shifts = [shift('a', '2026-12-21', '06:00', '18:00')];
    expect(computePayroll({ period, settings: S({ overtime: { enabled: true, weeklyHours: 40, dailyHours: 8, multiplier: 1.5 } }), shifts, rates: [hourly], events: [] })[0]!.overtimeMinutes).toBe(240);
    expect(computePayroll({ period, settings: S(), shifts, rates: [{ ...hourly, overtimeExempt: true }], events: [] })[0]!.overtimeMinutes).toBe(0);
    const long = ['21', '22', '23', '24', '25'].map((d) => shift(d, `2026-12-${d}`, '08:00', '17:00'));
    expect(computePayroll({ period, settings: S({ overtime: { enabled: false, weeklyHours: 40, dailyHours: 0, multiplier: 1.5 } }), shifts: long, rates: [hourly], events: [] })[0]!.overtimeMinutes).toBe(0);
  });

  it('uses the rate in force on each day (a raise mid-period)', () => {
    const shifts = [shift('a', '2026-12-21', '08:00', '18:00'), shift('b', '2026-12-24', '08:00', '18:00')];
    const rates = [hourly, { ...hourly, rateCents: 2500, effectiveFrom: '2026-12-23' }];
    const [p] = computePayroll({ period, settings: S(), shifts, rates, events: [] });
    expect(p!.totalCents).toBe(20_000 + 25_000);
    expect(p!.rateCents).toBe(2500);
  });

  it('per event, day rate and salary', () => {
    const shifts = [shift('a', '2026-12-21', '08:00', '12:00'), shift('b', '2026-12-21', '13:00', '15:00'), shift('c', '2026-12-22', '08:00', '12:00')];
    const events = [{ userId: 'u1', date: '2026-12-21' }, { userId: 'u1', date: '2026-12-22' }, { userId: 'u1', date: '2026-12-29' }];
    const base = { userId: 'u1', overtimeExempt: false, effectiveFrom: '2026-01-01' };
    expect(computePayroll({ period, settings: S(), shifts, rates: [{ ...base, payType: 'per_event', rateCents: 15_000 }], events })[0]!.totalCents).toBe(30_000);
    expect(computePayroll({ period, settings: S(), shifts, rates: [{ ...base, payType: 'daily', rateCents: 18_000 }], events })[0]!.totalCents).toBe(36_000);
    const sal = computePayroll({ period, settings: S(), shifts, rates: [{ ...base, payType: 'salary', rateCents: 100_000 }], events })[0]!;
    expect(sal.totalCents).toBe(100_000);
    expect(sal.minutes).toBe(600);
    expect(sal.overtimeMinutes).toBe(0);
  });

  it('flags hours worked with no rate set', () => {
    const [p] = computePayroll({ period, settings: S(), shifts: [shift('a', '2026-12-21', '08:00', '12:00')], rates: [], events: [] });
    expect(p!.missingRate).toBe(true);
    expect(p!.totalCents).toBe(0);
  });
});

describe('the clock', () => {
  const sa: Warehouse = { id: 'sa', name: 'San Antonio Warehouse', lat: 29.4241, lng: -98.4936, radiusM: 150, timezone: 'America/Chicago' };
  const troy: Warehouse = { id: 'tro', name: 'Troy Warehouse', lat: 31.2, lng: -97.3, radiusM: 150, timezone: 'America/Chicago' };
  const W = [sa, troy];
  const atSa = { lat: 29.4245, lng: -98.4936, accuracyM: 20 }; // ~45 m away
  const far = { lat: 29.5, lng: -98.4936, accuracyM: 15 }; // ~8 km
  const open = { id: 's1', startedAt: at('2026-12-22T13:00:00Z'), returnedAt: null, workDate: '2026-12-22', locationId: 'sa' };
  const todo = [{ orderId: 'o1', closedOut: false }];
  const done = [{ orderId: 'o1', closedOut: true }];

  it('finds the nearest warehouse, giving the GPS accuracy the benefit of the doubt', () => {
    expect(nearestWarehouse(atSa, W)!.warehouse.id).toBe('sa');
    expect(nearestWarehouse({ lat: 29.4262, lng: -98.4936, accuracyM: 100 }, W)!.inside).toBe(true); // ~233 m, ±100
    expect(nearestWarehouse({ lat: 29.4262, lng: -98.4936, accuracyM: 5 }, W)!.inside).toBe(false);
  });

  it('auto clock-in only on a day with an event still to do (the default)', () => {
    expect(decideClock({ kind: 'enter', fix: atSa, settings: S(), warehouses: W, open: null, events: todo }).action).toBe('open');
    expect(decideClock({ kind: 'enter', fix: atSa, settings: S(), warehouses: W, open: null, events: [] })).toMatchObject({ action: 'none', outcome: 'no_event_today' });
    expect(decideClock({ kind: 'enter', fix: atSa, settings: S(), warehouses: W, open: null, events: done })).toMatchObject({ action: 'none', outcome: 'events_done' });
    expect(decideClock({ kind: 'enter', fix: atSa, settings: S({ autoClockIn: 'always' }), warehouses: W, open: null, events: [] })).toMatchObject({ action: 'open', flags: ['unscheduled'] });
    expect(decideClock({ kind: 'enter', fix: atSa, settings: S({ autoClockIn: 'off' }), warehouses: W, open: null, events: todo }).action).toBe('none');
    expect(decideClock({ kind: 'enter', fix: atSa, settings: S({ enabled: false }), warehouses: W, open: null, events: todo }).action).toBe('reject');
  });

  it('the full day: arrive → leave for the venue (keeps running) → back → leave after close-out (clock out)', () => {
    const s = S();
    expect(decideClock({ kind: 'exit', fix: far, settings: s, warehouses: W, open, events: todo })).toMatchObject({ action: 'none', outcome: 'leaving_for_event' });
    expect(decideClock({ kind: 'enter', fix: atSa, settings: s, warehouses: W, open, events: done }).action).toBe('returned');
    expect(decideClock({ kind: 'exit', fix: far, settings: s, warehouses: W, open, events: done }).action).toBe('close');
  });

  it('“arrive back” rule closes on the return instead', () => {
    const s = S({ clockOut: 'arrive_back' });
    expect(decideClock({ kind: 'enter', fix: atSa, settings: s, warehouses: W, open, events: done }).action).toBe('close');
    expect(decideClock({ kind: 'enter', fix: atSa, settings: s, warehouses: W, open, events: todo }).action).toBe('returned');
    expect(decideClock({ kind: 'exit', fix: far, settings: s, warehouses: W, open, events: done }).action).toBe('none');
  });

  it('ignores a geofence event whose own GPS is far from every warehouse', () => {
    expect(decideClock({ kind: 'enter', fix: far, settings: S(), warehouses: W, open: null, events: todo })).toMatchObject({ action: 'none', outcome: 'fix_disagrees' });
  });

  it('the switch must be at a warehouse to clock in', () => {
    expect(decideClock({ kind: 'switch_on', fix: null, settings: S(), warehouses: W, open: null, events: todo })).toMatchObject({ action: 'reject', outcome: 'no_location' });
    expect(decideClock({ kind: 'switch_on', fix: far, settings: S(), warehouses: W, open: null, events: todo })).toMatchObject({ action: 'reject', outcome: 'outside_zone' });
    expect((decideClock({ kind: 'switch_on', fix: far, settings: S(), warehouses: W, open: null, events: todo }) as { message: string }).message).toMatch(/5\.\d mi from San Antonio Warehouse/);
    expect(decideClock({ kind: 'switch_on', fix: { ...atSa, accuracyM: 900 }, settings: S(), warehouses: W, open: null, events: todo })).toMatchObject({ outcome: 'weak_gps' });
    expect(decideClock({ kind: 'switch_on', fix: atSa, settings: S(), warehouses: [], open: null, events: todo })).toMatchObject({ outcome: 'no_warehouse' });
    expect(decideClock({ kind: 'switch_on', fix: atSa, settings: S(), warehouses: W, open: null, events: [] })).toMatchObject({ action: 'open', scheduled: false, flags: ['unscheduled'] });
    expect(decideClock({ kind: 'switch_on', fix: atSa, settings: S(), warehouses: W, open, events: todo })).toMatchObject({ outcome: 'already_open' });
  });

  it('the switch clocks out anywhere (flagged) or only at a warehouse', () => {
    expect(decideClock({ kind: 'switch_off', fix: far, settings: S(), warehouses: W, open, events: todo })).toMatchObject({ action: 'close', flags: ['clock_out_away'] });
    expect(decideClock({ kind: 'switch_off', fix: atSa, settings: S(), warehouses: W, open, events: todo })).toMatchObject({ action: 'close', flags: [] });
    expect(decideClock({ kind: 'switch_off', fix: far, settings: S({ manualClockOut: 'warehouse_only' }), warehouses: W, open, events: todo })).toMatchObject({ action: 'reject', outcome: 'outside_zone' });
    expect(decideClock({ kind: 'switch_off', fix: atSa, settings: S(), warehouses: W, open: null, events: todo })).toMatchObject({ outcome: 'not_open' });
  });

  it('an unscheduled shift closes when he leaves the warehouse', () => {
    expect(decideClock({ kind: 'exit', fix: far, settings: S(), warehouses: W, open, events: [] }).action).toBe('close');
  });
  it('a zone signal with no GPS fix still clocks in, flagged "no GPS"; a weak fix is flagged', () => {
    const z = decideClock({ kind: 'enter', fix: null, settings: S(), warehouses: W, open: null, events: todo, zone: sa });
    expect(z.action).toBe('open');
    expect(z.action === 'open' && z.flags).toEqual(['no_gps']);
    expect(decideClock({ kind: 'enter', fix: null, settings: S(), warehouses: W, open: null, events: todo }).action).toBe('none');
    const weak = decideClock({ kind: 'switch_on', fix: { ...atSa, accuracyM: 300 }, settings: S(), warehouses: W, open: null, events: todo });
    expect(weak.action === 'open' && weak.flags).toEqual(['weak_gps']);
    const good = decideClock({ kind: 'switch_on', fix: atSa, settings: S(), warehouses: W, open: null, events: todo });
    expect(good.action === 'open' && good.flags).toEqual([]);
  });
});

describe('pay rounding and salaried people', () => {
  const period = { start: '2026-12-20', end: '2026-12-26' };
  it('adds minutes up per rate before rounding (50 one-minute shifts at $20/h = $16.67)', () => {
    const shifts = Array.from({ length: 50 }, (_, i) => ({ id: `s${i}`, userId: 'u1', workDate: '2026-12-21', startedAt: at(`2026-12-21T10:${String(i).padStart(2, '0')}:00Z`), endedAt: at(`2026-12-21T10:${String(i).padStart(2, '0')}:59Z`) }));
    // paidMinutes rounds 59 s to 1 min each
    const [p] = computePayroll({ period, settings: S({ overtime: { ...DEFAULT_PAYROLL_SETTINGS.overtime, enabled: false } }), shifts, rates: [{ userId: 'u1', payType: 'hourly', rateCents: 2000, overtimeExempt: false, effectiveFrom: '2026-01-01' }], events: [] });
    expect(p!.minutes).toBe(50);
    expect(p!.totalCents).toBe(1667);
  });
  it('pays a salary in a period with no shifts when the person is listed', () => {
    const [p] = computePayroll({ period, settings: S(), shifts: [], rates: [{ userId: 'u9', payType: 'salary', rateCents: 400000, overtimeExempt: true, effectiveFrom: '2026-01-01' }], events: [], people: ['u9'] });
    expect(p!.totalCents).toBe(400000);
  });
  it('a short day on the day rate waits for a decision: paid once approved, not paid if declined', () => {
    const rates = [{ userId: 'u1', payType: 'daily' as const, rateCents: 15000, overtimeExempt: true, effectiveFrom: '2026-01-01' }];
    const shifts = [shift('a', '2026-12-21', '10:00', '10:01'), shift('b', '2026-12-22', '08:00', '16:00')];
    const base = { period, settings: S(), shifts, rates, events: [] };
    const [held] = computePayroll(base);
    expect(held!.shortDays).toEqual([{ date: '2026-12-21', minutes: 1, rateCents: 15000, decision: 'pending' }]);
    expect(held!.totalCents).toBe(15000); // only the full day
    expect(held!.heldCents).toBe(15000);
    expect(computePayroll({ ...base, dayReviews: [{ userId: 'u1', date: '2026-12-21', decision: 'pay' }] })[0]!).toMatchObject({ totalCents: 30000, heldCents: 0 });
    expect(computePayroll({ ...base, dayReviews: [{ userId: 'u1', date: '2026-12-21', decision: 'no_pay' }] })[0]!).toMatchObject({ totalCents: 15000, heldCents: 0 });
    expect(computePayroll({ ...base, settings: S({ dayRateMinHours: 0 }) })[0]!).toMatchObject({ totalCents: 30000, shortDays: [] });
  });
  it('defaults never pick what coaches see or mark setup done', () => {
    expect(DEFAULT_PAYROLL_SETTINGS.showPayToCoach).toBe(false);
    expect(DEFAULT_PAYROLL_SETTINGS.setupConfirmed).toBe(false);
  });
});
