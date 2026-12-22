/**
 * Coach payroll (Mark, MGM, 22 Dec 2026): hours logged by the warehouse geofence or a GPS-checked
 * switch, pay per coach (hourly, per event, per day or a salary), overtime, pay periods.
 * Pure functions, shared by the server (which enforces every rule), the coach portal and the
 * manager's timesheets. Every rule is a workspace setting (TenantPreferences.payroll).
 */
import { z } from 'zod';
import { haversineMeters, type LatLng } from './coach';
import { addDays } from './time';

// --- settings -----------------------------------------------------------------------------------

export const PAY_TYPES = ['hourly', 'per_event', 'daily', 'salary'] as const;
export type PayType = (typeof PAY_TYPES)[number];
export const PAY_TYPE_LABELS: Record<PayType, { label: string; unit: string }> = {
  hourly: { label: 'Hourly', unit: 'per hour' },
  per_event: { label: 'Per event', unit: 'per event' },
  daily: { label: 'Day rate', unit: 'per day worked' },
  salary: { label: 'Salary', unit: 'per pay period' },
};

export const PAY_PERIODS = ['weekly', 'biweekly', 'semimonthly', 'monthly'] as const;
export type PayPeriodKind = (typeof PAY_PERIODS)[number];
export const PAY_PERIOD_LABELS: Record<PayPeriodKind, string> = {
  weekly: 'Every week', biweekly: 'Every two weeks', semimonthly: 'Twice a month (1st–15th, 16th–end)', monthly: 'Every month',
};

export const WEEK_DAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'] as const;
export type WeekDay = (typeof WEEK_DAYS)[number];

export const AUTO_CLOCK_IN = ['event_days', 'always', 'off'] as const;
export const CLOCK_OUT_RULES = ['leave_after_return', 'arrive_back'] as const;
export const MANUAL_CLOCK_OUT = ['anywhere_flagged', 'warehouse_only'] as const;
export const ROUNDING_STEPS = [0, 1, 5, 6, 10, 15] as const;

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

export const payrollSettingsSchema = z.object({
  /** Off until the workspace turns it on: nobody is clocked in before that. */
  enabled: z.boolean().default(false),
  period: z.enum(PAY_PERIODS).default('biweekly'),
  /** Any first day of a two-week period (biweekly only). */
  periodAnchor: isoDate.default('2026-01-04'),
  /** First day of the overtime work week. */
  weekStartsOn: z.enum(WEEK_DAYS).default('sunday'),
  overtime: z.object({
    enabled: z.boolean().default(true),
    weeklyHours: z.coerce.number().min(1).max(168).default(40),
    /** Daily overtime threshold; 0 = none (federal rule is weekly only). */
    dailyHours: z.coerce.number().min(0).max(24).default(0),
    multiplier: z.coerce.number().min(1).max(3).default(1.5),
  }).default({ enabled: true, weeklyHours: 40, dailyHours: 0, multiplier: 1.5 }),
  /** Round each shift to the nearest N minutes (0 = exact). */
  roundingMinutes: z.coerce.number().int().refine((n) => (ROUNDING_STEPS as readonly number[]).includes(n), 'Pick a rounding step.').default(0),
  /** Unpaid break taken off shifts of at least afterHours (afterHours 0 = never). */
  autoBreak: z.object({
    afterHours: z.coerce.number().min(0).max(24).default(0),
    minutes: z.coerce.number().int().min(0).max(120).default(30),
  }).default({ afterHours: 0, minutes: 30 }),
  /** When arriving at the warehouse starts the clock: only on days with an assigned event, every time, or never (switch only). */
  autoClockIn: z.enum(AUTO_CLOCK_IN).default('event_days'),
  /** When the clock stops by itself after the last event is closed out. */
  clockOut: z.enum(CLOCK_OUT_RULES).default('leave_after_return'),
  /** Where the switch may clock out: anywhere (flagged when away from a warehouse) or only at a warehouse. */
  manualClockOut: z.enum(MANUAL_CLOCK_OUT).default('anywhere_flagged'),
  /** Warehouse zone radius in meters (a location can set its own). */
  radiusMeters: z.coerce.number().int().min(50).max(2000).default(150),
  /** A shift still open after this many hours is closed there and flagged for the manager. */
  maxShiftHours: z.coerce.number().min(4).max(24).default(16),
  /** Coaches see their estimated pay next to their hours (off until the owner chooses). */
  showPayToCoach: z.boolean().default(false),
  /**
   * The owner chose the pay period, overtime and what coaches see (never defaulted silently):
   * payroll cannot be turned on until they have.
   */
  setupConfirmed: z.boolean().default(false),
  /** Shifts must be approved before they are exported. */
  requireApproval: z.boolean().default(true),
  /**
   * Day rate: a day with fewer paid hours than this is not paid until an owner or admin approves it
   * with a note (0 = always pay the full day).
   */
  dayRateMinHours: z.coerce.number().min(0).max(24).default(4),
});
export type PayrollSettings = z.infer<typeof payrollSettingsSchema>;
export const DEFAULT_PAYROLL_SETTINGS: PayrollSettings = payrollSettingsSchema.parse({});

export const payRateSchema = z.object({
  payType: z.enum(PAY_TYPES),
  /** Dollars (or the workspace currency) per unit of the pay type. */
  rateCents: z.coerce.number().int().min(0).max(100_000_000),
  overtimeExempt: z.boolean().default(false),
  effectiveFrom: isoDate,
});
export type PayRateInput = z.infer<typeof payRateSchema>;

// --- periods ------------------------------------------------------------------------------------

export type Period = { start: string; end: string };

const dow = (date: string) => new Date(`${date}T12:00:00Z`).getUTCDay();
const daysBetween = (a: string, b: string) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000);
const lastOfMonth = (date: string) => {
  const [y, m] = date.split('-').map(Number) as [number, number];
  return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
};

/** First day of the overtime work week holding `date`. */
export function workweekStart(date: string, weekStartsOn: WeekDay): string {
  return addDays(date, -((dow(date) - WEEK_DAYS.indexOf(weekStartsOn) + 7) % 7));
}

/** The pay period holding a work date (inclusive start and end dates). */
export function periodFor(date: string, s: Pick<PayrollSettings, 'period' | 'periodAnchor' | 'weekStartsOn'>): Period {
  switch (s.period) {
    case 'weekly': {
      const start = workweekStart(date, s.weekStartsOn);
      return { start, end: addDays(start, 6) };
    }
    case 'biweekly': {
      const n = Math.floor(daysBetween(s.periodAnchor, date) / 14);
      const start = addDays(s.periodAnchor, n * 14);
      return { start, end: addDays(start, 13) };
    }
    case 'semimonthly': {
      const ym = date.slice(0, 8);
      return Number(date.slice(8)) <= 15 ? { start: `${ym}01`, end: `${ym}15` } : { start: `${ym}16`, end: lastOfMonth(date) };
    }
    case 'monthly':
      return { start: `${date.slice(0, 8)}01`, end: lastOfMonth(date) };
  }
}

export const previousPeriod = (p: Period, s: Parameters<typeof periodFor>[1]) => periodFor(addDays(p.start, -1), s);
export const nextPeriod = (p: Period, s: Parameters<typeof periodFor>[1]) => periodFor(addDays(p.end, 1), s);
export const inPeriod = (date: string, p: Period) => date >= p.start && date <= p.end;

// --- minutes ------------------------------------------------------------------------------------

export type ShiftTimes = { startedAt: Date; endedAt: Date | null };

/** Paid minutes of one shift: elapsed, less the automatic break, rounded to the step. Open shifts count to `now`. */
export function paidMinutes(s: ShiftTimes, settings: Pick<PayrollSettings, 'roundingMinutes' | 'autoBreak'>, now = new Date()): number {
  const end = s.endedAt ?? now;
  let min = Math.max(0, (end.getTime() - s.startedAt.getTime()) / 60_000);
  const { afterHours, minutes } = settings.autoBreak;
  if (afterHours > 0 && min >= afterHours * 60) min = Math.max(0, min - minutes);
  const step = settings.roundingMinutes;
  return step > 0 ? Math.round(min / step) * step : Math.round(min);
}

export const formatMinutes = (min: number) => `${Math.floor(min / 60)}h ${String(Math.round(min % 60)).padStart(2, '0')}m`;
export const decimalHours = (min: number) => Math.round((min / 60) * 100) / 100;

// --- pay ----------------------------------------------------------------------------------------

export type PayRate = { userId: string; payType: PayType; rateCents: number; overtimeExempt: boolean; effectiveFrom: string };
/** A manager's decision on a short day-rate day: pay the day or not (with a note). */
export type DayReview = { userId: string; date: string; decision: 'pay' | 'no_pay' };
export type ShortDay = { date: string; minutes: number; rateCents: number; decision: 'pending' | 'pay' | 'no_pay' };
export type PayShift = ShiftTimes & { id: string; userId: string; workDate: string };
export type ShiftPay = { id: string; workDate: string; minutes: number; regularMinutes: number; overtimeMinutes: number; cents: number; noRate: boolean };
export type PersonPay = {
  userId: string;
  payType: PayType | null;
  rateCents: number | null;
  minutes: number;
  regularMinutes: number;
  overtimeMinutes: number;
  days: number;
  events: number;
  regularCents: number;
  overtimeCents: number;
  /** Per-event, day-rate and salary pay. */
  otherCents: number;
  totalCents: number;
  /** Worked on a date with no pay rate set. */
  missingRate: boolean;
  /** Day-rate days shorter than the minimum: paid only once approved. */
  shortDays: ShortDay[];
  /** Day pay waiting for a decision (not in totalCents). */
  heldCents: number;
  shifts: ShiftPay[];
};

/** The rate in force on a date: the latest one effective on or before it. */
export function rateOn(rates: readonly PayRate[], userId: string, date: string): PayRate | null {
  let best: PayRate | null = null;
  for (const r of rates) if (r.userId === userId && r.effectiveFrom <= date && (!best || r.effectiveFrom > best.effectiveFrom)) best = r;
  return best;
}

/**
 * Pay for one period. `shifts` must include the whole work weeks that overlap the period (from
 * workweekStart(period.start)): hours earlier in the same week count towards weekly overtime but
 * are paid in their own period. `events` = the events each person worked (one per order and date).
 */
export function computePayroll(input: {
  period: Period;
  settings: PayrollSettings;
  shifts: readonly PayShift[];
  rates: readonly PayRate[];
  events: readonly { userId: string; date: string }[];
  people?: readonly string[];
  dayReviews?: readonly DayReview[];
  now?: Date;
}): PersonPay[] {
  const { period, settings, rates, now = new Date() } = input;
  const ot = settings.overtime;
  const ids = new Set([...(input.people ?? []), ...input.shifts.filter((s) => inPeriod(s.workDate, period)).map((s) => s.userId), ...input.events.filter((e) => inPeriod(e.date, period)).map((e) => e.userId)]);
  const out: PersonPay[] = [];
  for (const userId of ids) {
    const mine = input.shifts.filter((s) => s.userId === userId).sort((a, b) => a.startedAt.getTime() - b.startedAt.getTime());
    const weekRegular = new Map<string, number>();
    const dayTotal = new Map<string, number>();
    const shifts: ShiftPay[] = [];
    for (const s of mine) {
      const min = paidMinutes(s, settings, now);
      const rate = rateOn(rates, userId, s.workDate);
      const otApplies = ot.enabled && (rate?.payType ?? 'hourly') === 'hourly' && !rate?.overtimeExempt;
      let overtime = 0;
      if (otApplies) {
        const before = dayTotal.get(s.workDate) ?? 0;
        const daily = ot.dailyHours > 0 ? Math.max(0, before + min - ot.dailyHours * 60) - Math.max(0, before - ot.dailyHours * 60) : 0;
        const week = workweekStart(s.workDate, settings.weekStartsOn);
        const reg = weekRegular.get(week) ?? 0;
        const rest = min - daily;
        const weekly = Math.max(0, reg + rest - ot.weeklyHours * 60) - Math.max(0, reg - ot.weeklyHours * 60);
        overtime = Math.min(min, daily + weekly);
        weekRegular.set(week, reg + (min - overtime));
      }
      dayTotal.set(s.workDate, (dayTotal.get(s.workDate) ?? 0) + min);
      if (!inPeriod(s.workDate, period)) continue;
      const regular = min - overtime;
      const hourly = rate?.payType === 'hourly' ? rate.rateCents : 0;
      const cents = Math.round((hourly * regular) / 60) + Math.round((hourly * ot.multiplier * overtime) / 60);
      shifts.push({ id: s.id, workDate: s.workDate, minutes: min, regularMinutes: regular, overtimeMinutes: overtime, cents, noRate: !rate });
    }
    const days = [...new Set(shifts.map((s) => s.workDate))];
    const events = input.events.filter((e) => e.userId === userId && inPeriod(e.date, period));
    let otherCents = 0;
    let heldCents = 0;
    const shortDays: ShortDay[] = [];
    const minDay = (settings.dayRateMinHours ?? 0) * 60;
    for (const d of days) {
      const r = rateOn(rates, userId, d);
      if (r?.payType !== 'daily') continue;
      const worked = shifts.filter((s) => s.workDate === d).reduce((n, s) => n + s.minutes, 0);
      if (minDay > 0 && worked < minDay) {
        const decision = input.dayReviews?.find((x) => x.userId === userId && x.date === d)?.decision ?? 'pending';
        shortDays.push({ date: d, minutes: worked, rateCents: r.rateCents, decision });
        if (decision === 'pay') otherCents += r.rateCents;
        else if (decision === 'pending') heldCents += r.rateCents;
        continue;
      }
      otherCents += r.rateCents;
    }
    for (const e of events) { const r = rateOn(rates, userId, e.date); if (r?.payType === 'per_event') otherCents += r.rateCents; }
    const salary = rateOn(rates, userId, period.end);
    if (salary?.payType === 'salary') otherCents += salary.rateCents;
    const current = rateOn(rates, userId, period.end) ?? rateOn(rates, userId, period.start);
    const regularMinutes = shifts.reduce((n, s) => n + s.regularMinutes, 0);
    const overtimeMinutes = shifts.reduce((n, s) => n + s.overtimeMinutes, 0);
    // Hourly pay: minutes added up per rate, rounded once (not per shift, which loses cents).
    const byRate = new Map<number, { regular: number; overtime: number }>();
    for (const s of shifts) {
      const r = rateOn(rates, userId, s.workDate);
      if (r?.payType !== 'hourly') continue;
      const g = byRate.get(r.rateCents) ?? { regular: 0, overtime: 0 };
      g.regular += s.regularMinutes;
      g.overtime += s.overtimeMinutes;
      byRate.set(r.rateCents, g);
    }
    let regularCents = 0;
    let overtimeCents = 0;
    for (const [rate, g] of byRate) {
      regularCents += Math.round((rate * g.regular) / 60);
      overtimeCents += Math.round((rate * ot.multiplier * g.overtime) / 60);
    }
    const hourlyCents = regularCents + overtimeCents;
    out.push({
      userId,
      payType: current?.payType ?? null,
      rateCents: current?.rateCents ?? null,
      minutes: regularMinutes + overtimeMinutes,
      regularMinutes,
      overtimeMinutes,
      days: days.length,
      events: events.length,
      regularCents,
      overtimeCents,
      otherCents,
      totalCents: hourlyCents + otherCents,
      missingRate: shifts.some((s) => s.noRate) || (events.length > 0 && !current),
      shortDays,
      heldCents,
      shifts,
    });
  }
  return out;
}

// --- the clock ----------------------------------------------------------------------------------

export type Warehouse = LatLng & { id: string; name: string; radiusM: number; timezone: string };
export type ClockFix = LatLng & { accuracyM?: number | null };

/** A fix less precise than this still counts, but the shift is flagged "weak GPS" for the manager. */
export const WEAK_GPS_M = 100;
const gpsFlags = (fix: ClockFix | null) => (fix && (fix.accuracyM ?? 0) > WEAK_GPS_M ? ['weak_gps'] : []);

/** GPS worse than this cannot prove where the coach is. */
export const MAX_CLOCK_ACCURACY_M = 500;

/** The nearest warehouse and whether the fix is inside its zone (the fix's accuracy, up to 150 m, counts in its favour). */
export function nearestWarehouse(fix: ClockFix, warehouses: readonly Warehouse[]): { warehouse: Warehouse; distanceM: number; inside: boolean } | null {
  let best: { warehouse: Warehouse; distanceM: number; inside: boolean } | null = null;
  for (const w of warehouses) {
    const d = haversineMeters(fix, w);
    if (!best || d < best.distanceM) best = { warehouse: w, distanceM: d, inside: d - Math.min(fix.accuracyM ?? 0, 150) <= w.radiusM };
  }
  return best;
}

export type ClockEventKind = 'enter' | 'exit' | 'switch_on' | 'switch_off';
export type OpenShift = { id: string; startedAt: Date; returnedAt: Date | null; workDate: string; locationId: string | null };
export type DayEvents = { orderId: string; closedOut: boolean }[];

export type ClockDecision =
  | { action: 'open'; warehouse: Warehouse; distanceM: number; scheduled: boolean; flags: string[]; message: string }
  | { action: 'close'; flags: string[]; distanceM: number | null; message: string }
  | { action: 'returned'; message: string }
  | { action: 'none'; outcome: string; message: string }
  | { action: 'reject'; outcome: string; message: string };

const distanceText = (m: number) => (m >= 1609 ? `${(m / 1609.344).toFixed(1)} mi` : `${Math.round(m * 3.281)} ft`);

/**
 * What one clock event does. Geofence events come from the phone app (enter / exit a warehouse
 * zone); switch events from the coach's Clock in / Clock out switch. `events` are the coach's
 * events on the work day (today for a new shift, the shift's day otherwise).
 */
export function decideClock(input: {
  kind: ClockEventKind;
  fix: ClockFix | null;
  settings: PayrollSettings;
  warehouses: readonly Warehouse[];
  open: OpenShift | null;
  events: DayEvents;
  /**
   * The zone the phone's operating system reported crossing, when the phone had no GPS fix to send.
   * An arrival can still clock in on it, but the shift is flagged "no GPS" (the server cannot check it).
   */
  zone?: Warehouse | null;
}): ClockDecision {
  const { kind, fix, settings, warehouses, open, events } = input;
  if (!settings.enabled) return { action: 'reject', outcome: 'payroll_off', message: 'Hours are not tracked in this workspace.' };
  const near = fix ? nearestWarehouse(fix, warehouses) : null;
  const allClosed = events.length > 0 && events.every((e) => e.closedOut);
  const pending = events.some((e) => !e.closedOut);

  if (kind === 'switch_on') {
    if (open) return { action: 'reject', outcome: 'already_open', message: 'You are already clocked in.' };
    if (!fix) return { action: 'reject', outcome: 'no_location', message: 'Turn on location for this app: clocking in checks that you are at the warehouse.' };
    if ((fix.accuracyM ?? 0) > MAX_CLOCK_ACCURACY_M) return { action: 'reject', outcome: 'weak_gps', message: 'Your GPS signal is too weak to confirm where you are. Step outside or near a window and try again.' };
    if (!near) return { action: 'reject', outcome: 'no_warehouse', message: 'No warehouse has a map pin yet. Ask your manager to set the address of each location.' };
    if (!near.inside) return { action: 'reject', outcome: 'outside_zone', message: `You are ${distanceText(near.distanceM)} from ${near.warehouse.name}. Clock in when you get to the warehouse.` };
    const flags = [...(events.length ? [] : ['unscheduled']), ...gpsFlags(fix)];
    return { action: 'open', warehouse: near.warehouse, distanceM: near.distanceM, scheduled: events.length > 0, flags, message: `Clocked in at ${near.warehouse.name}.` };
  }

  if (kind === 'switch_off') {
    if (!open) return { action: 'reject', outcome: 'not_open', message: 'You are not clocked in.' };
    if (!fix) return { action: 'reject', outcome: 'no_location', message: 'Turn on location for this app: clocking out records where you are.' };
    const away = !near || !near.inside;
    if (away && settings.manualClockOut === 'warehouse_only') {
      return { action: 'reject', outcome: 'outside_zone', message: near ? `Clock out at the warehouse: you are ${distanceText(near.distanceM)} from ${near.warehouse.name}.` : 'Clock out at the warehouse.' };
    }
    return { action: 'close', flags: away ? ['clock_out_away'] : [], distanceM: near?.distanceM ?? null, message: away ? 'Clocked out. You were away from the warehouse, so your manager will see that.' : 'Clocked out.' };
  }

  // Geofence arrival: the phone says the coach is in a zone; its fix (when there is one) must agree.
  // (On exit he is moving away, so a far fix is expected.)
  if (kind === 'enter' && fix && near && !near.inside && (fix.accuracyM ?? 0) <= MAX_CLOCK_ACCURACY_M && near.distanceM > near.warehouse.radiusM * 3) {
    return { action: 'none', outcome: 'fix_disagrees', message: 'The phone reported the warehouse zone but its location was elsewhere.' };
  }

  if (kind === 'enter') {
    if (open) {
      if (settings.clockOut === 'arrive_back' && allClosed) return { action: 'close', flags: [], distanceM: near?.distanceM ?? null, message: 'Back at the warehouse after the last event: clocked out.' };
      return { action: 'returned', message: 'Back at the warehouse.' };
    }
    if (settings.autoClockIn === 'off') return { action: 'none', outcome: 'auto_off', message: 'Automatic clock-in is off; use the switch.' };
    if (settings.autoClockIn === 'event_days' && !pending) return { action: 'none', outcome: events.length ? 'events_done' : 'no_event_today', message: events.length ? 'All of today’s events are closed out.' : 'No event assigned today, so the clock did not start. Use the switch if you are working.' };
    const w = near?.warehouse ?? (fix ? null : input.zone ?? null);
    if (!w) return { action: 'none', outcome: 'no_location', message: 'Arrival detected without a location.' };
    const flags = [...(events.length ? [] : ['unscheduled']), ...(near ? (near.inside ? gpsFlags(fix) : ['weak_gps']) : ['no_gps'])];
    return { action: 'open', warehouse: w, distanceM: near?.distanceM ?? 0, scheduled: events.length > 0, flags, message: `Clocked in automatically at ${w.name}.` };
  }

  // exit
  if (!open) return { action: 'none', outcome: 'not_open', message: 'Left the warehouse (not clocked in).' };
  if (events.length === 0) return { action: 'close', flags: [], distanceM: near?.distanceM ?? null, message: 'Left the warehouse (no event today): clocked out.' };
  if (settings.clockOut === 'leave_after_return' && allClosed) return { action: 'close', flags: [], distanceM: near?.distanceM ?? null, message: 'Left the warehouse after the last event: clocked out.' };
  return { action: 'none', outcome: 'leaving_for_event', message: 'Left the warehouse; the clock keeps running.' };
}
