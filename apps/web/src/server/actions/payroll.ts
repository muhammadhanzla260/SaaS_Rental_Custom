'use server';

import { z } from 'zod';
import { can, payRateSchema, payrollSettingsSchema, validLatLng, type ClockFix } from '@rental/core';
import {
  addShift, approvePeriod, closeOpenShifts, deletePayRate, deleteShift, editShift, payRateHistory, periodApprovals, recordClockEvent, registerCoachDevice, reopenPeriod,
  reviewShortDay, revokeCoachDevice, setPayRate, shortDayHistory, shiftHistory, updatePreferences, type ClockResult, type PayRateHistory, type PeriodApprovals,
} from '@rental/db';
import { minorPerMajor, type ActionResult } from '@rental/kernel';
import { ActionError, assertWritable, clientIp, getTenantContext, requirePermission, requireView } from '../context';
import { db } from '../db';
import { run } from './run';

const uuid = z.string().uuid();
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const periodInput = z.object({ start: date, end: date });

/** Coaches and crew on their own phone (support sessions are read-only). */
async function requireField(slug: string) {
  const ctx = await getTenantContext(slug);
  assertWritable(ctx);
  // Clock-in checks the coach is at the warehouse, and pairing is for the coach's own phone: never support.
  if (ctx.impersonation) throw new ActionError('Only the coach can clock in or pair a phone, from their own phone.');
  if (!can(ctx.role, 'coach.portal', ctx.membership?.permissions ?? [])) throw new ActionError('Hours are logged by coaches and crew.');
  return { ...ctx, actor: { type: 'user' as const, userId: ctx.user.id, ip: await clientIp() } };
}

const fixSchema = z.object({ lat: z.number(), lng: z.number(), accuracy: z.number().nullish() }).nullish();
function toFix(raw: unknown): ClockFix | null {
  const p = fixSchema.safeParse(raw);
  if (!p.success || !p.data) return null;
  const at = validLatLng(p.data.lat, p.data.lng);
  const acc = p.data.accuracy;
  return at ? { ...at, accuracyM: acc == null ? null : !Number.isFinite(acc) || acc < 0 ? 99_999 : Math.round(acc) } : null;
}

// --- the coach ----------------------------------------------------------------------------------

/**
 * The Clock in / Clock out switch: the phone's GPS fix goes with it (clock-in must be at a warehouse).
 * Recorded as "web": this is the signed-in portal (even inside the app); only the device-token API is "app".
 */
export async function clockSwitchAction(slug: string, on: boolean, fix: unknown): Promise<ActionResult<ClockResult>> {
  return run(async () => {
    const ctx = await requireField(slug);
    const r = await recordClockEvent(db, ctx.tenant.id, ctx.actor, { kind: on ? 'switch_on' : 'switch_off', fix: toFix(fix), source: 'web' });
    return r.ok ? { ok: true, data: r, message: r.message } : { ok: false, error: r.message };
  });
}

const pairInput = z.object({ platform: z.enum(['ios', 'android']), label: z.string().max(80).nullish(), appVersion: z.string().max(40).nullish() });

/** The coach app pairs itself from inside the signed-in portal; the token goes straight to the app's secure storage. */
export async function pairDeviceAction(slug: string, raw: unknown): Promise<ActionResult<{ token: string; deviceId: string }>> {
  return run(async () => {
    const ctx = await requireField(slug);
    const p = pairInput.safeParse(raw);
    if (!p.success) return { ok: false, error: 'This app version could not be paired. Update the app.' };
    const d = await registerCoachDevice(db, ctx.tenant.id, ctx.actor, p.data);
    return { ok: true, data: d };
  });
}

export async function unpairMyDeviceAction(slug: string, deviceId: string): Promise<ActionResult> {
  return run(async () => {
    const ctx = await requireField(slug);
    if (!uuid.safeParse(deviceId).success) return { ok: false, error: 'Unknown phone.' };
    await revokeCoachDevice(db, ctx.tenant.id, ctx.actor, deviceId, ctx.user.id);
    return { ok: true, message: 'Phone removed. Automatic clock-in is off on it.' };
  });
}

// --- the manager --------------------------------------------------------------------------------

/** Plain messages for the settings form (the form checks the same first). */
const SETTING_ERRORS: Record<string, string> = {
  radiusMeters: 'Clock-in zone radius: enter 50 to 2,000 meters.',
  maxShiftHours: 'Longest shift: enter 4 to 24 hours.',
  'autoBreak.afterHours': 'Unpaid break after: enter 0 to 24 hours.',
  'autoBreak.minutes': 'Break length: enter 0 to 120 minutes.',
  'overtime.weeklyHours': 'Overtime after hours per week: enter 1 to 168.',
  'overtime.dailyHours': 'Overtime after hours per day: enter 0 to 24.',
  'overtime.multiplier': 'Overtime rate: enter 1 to 3 (1.5 is time and a half).',
  periodAnchor: 'Pick the date a pay period starts.',
  roundingMinutes: 'Pick a rounding step.',
  dayRateMinHours: 'Day rate, ask before paying a day under: enter 0 to 24 hours.',
};

export async function savePayrollSettingsAction(slug: string, raw: unknown): Promise<ActionResult> {
  return run(async () => {
    const ctx = await requirePermission(slug, 'payroll.manage');
    const p = payrollSettingsSchema.safeParse(raw);
    if (!p.success) {
      const path = p.error.issues[0]?.path.join('.') ?? '';
      return { ok: false, error: SETTING_ERRORS[path] ?? 'Some settings need attention. Check the numbers and try again.' };
    }
    // The pay period, overtime and what coaches see are the owner's choice, never a silent default.
    if (p.data.enabled && !p.data.setupConfirmed) return { ok: false, error: 'Choose the pay period, overtime and whether coaches see their pay before turning payroll on.' };
    await updatePreferences(db, ctx.tenant.id, ctx.actor, 'payroll', p.data);
    const closed = p.data.enabled ? 0 : await closeOpenShifts(db, ctx.tenant.id, ctx.actor);
    return {
      ok: true,
      message: p.data.enabled ? 'Payroll settings saved.' : `Saved. Payroll is off: nobody is clocked in.${closed ? ` ${closed} open shift${closed === 1 ? ' was' : 's were'} clocked out and flagged.` : ''}`,
    };
  });
}

/** Dollars from the form → cents (the workspace currency's minor unit). */
const rateForm = z.object({
  userId: z.string().min(1).max(100), payType: payRateSchema.shape.payType, rate: z.coerce.number().min(0).max(1_000_000),
  overtimeExempt: z.boolean().default(false), effectiveFrom: date, note: z.string().max(300).nullish(),
});

export async function setPayRateAction(slug: string, raw: unknown): Promise<ActionResult> {
  return run(async () => {
    const ctx = await requirePermission(slug, 'payroll.manage');
    const p = rateForm.safeParse(raw);
    if (!p.success) {
      const field = p.error.issues[0]?.path[0];
      return { ok: false, error: field === 'rate' ? 'Enter an amount from 0.01 to 1,000,000.' : field === 'effectiveFrom' ? 'Pick the date this pay starts.' : 'Check the pay and try again.' };
    }
    if (p.data.rate <= 0) return { ok: false, error: 'Enter an amount above 0.' };
    const rateCents = Math.round(p.data.rate * minorPerMajor(ctx.tenant.currency));
    await setPayRate(db, ctx.tenant.id, ctx.actor, p.data.userId, { ...payRateSchema.parse({ payType: p.data.payType, rateCents, overtimeExempt: p.data.overtimeExempt, effectiveFrom: p.data.effectiveFrom }), note: p.data.note ?? null });
    return { ok: true, message: `Pay saved, from ${p.data.effectiveFrom}.` };
  });
}

export async function deletePayRateAction(slug: string, rateId: string): Promise<ActionResult> {
  return run(async () => {
    const ctx = await requirePermission(slug, 'payroll.manage');
    if (!uuid.safeParse(rateId).success) return { ok: false, error: 'Unknown rate.' };
    await deletePayRate(db, ctx.tenant.id, ctx.actor, rateId);
    return { ok: true, message: 'Rate removed.' };
  });
}

const instant = z.string().datetime({ offset: true }).transform((s) => new Date(s));
const shiftForm = z.object({
  startedAt: instant,
  endedAt: instant.nullable(),
  locationId: uuid.nullable(),
  note: z.string().max(500).nullish(),
  reason: z.string().max(500),
});

export async function editShiftAction(slug: string, shiftId: string, raw: unknown): Promise<ActionResult> {
  return run(async () => {
    const ctx = await requirePermission(slug, 'payroll.manage');
    const p = shiftForm.safeParse(raw);
    if (!uuid.safeParse(shiftId).success || !p.success) return { ok: false, error: 'Check the times.' };
    await editShift(db, ctx.tenant.id, ctx.actor, shiftId, p.data, p.data.reason);
    return { ok: true, message: 'Shift updated.' };
  });
}

export async function addShiftAction(slug: string, userId: string, raw: unknown): Promise<ActionResult> {
  return run(async () => {
    const ctx = await requirePermission(slug, 'payroll.manage');
    const p = shiftForm.safeParse(raw);
    if (!p.success || !p.data.endedAt || !userId) return { ok: false, error: 'Enter when the shift started and ended.' };
    await addShift(db, ctx.tenant.id, ctx.actor, userId, { ...p.data, endedAt: p.data.endedAt }, p.data.reason);
    return { ok: true, message: 'Shift added.' };
  });
}

export async function deleteShiftAction(slug: string, shiftId: string, reason: string): Promise<ActionResult> {
  return run(async () => {
    const ctx = await requirePermission(slug, 'payroll.manage');
    if (!uuid.safeParse(shiftId).success) return { ok: false, error: 'Unknown shift.' };
    await deleteShift(db, ctx.tenant.id, ctx.actor, shiftId, String(reason ?? ''));
    return { ok: true, message: 'Shift deleted.' };
  });
}

export type ShiftHistory = Awaited<ReturnType<typeof shiftHistory>>;

export async function shiftHistoryAction(slug: string, shiftId: string): Promise<ActionResult<ShiftHistory>> {
  return run(async () => {
    const ctx = await requireView(slug, 'payroll.manage');
    if (!uuid.safeParse(shiftId).success) return { ok: false, error: 'Unknown shift.' };
    return { ok: true, data: JSON.parse(JSON.stringify(await shiftHistory(db, ctx.tenant.id, shiftId))) };
  });
}

/** Every rate a person has had (in force, replaced, removed), with who changed it and when. */
export async function payRateHistoryAction(slug: string, userId: string): Promise<ActionResult<PayRateHistory>> {
  return run(async () => {
    const ctx = await requireView(slug, 'payroll.manage');
    if (!userId || userId.length > 100) return { ok: false, error: 'Unknown person.' };
    return { ok: true, data: JSON.parse(JSON.stringify(await payRateHistory(db, ctx.tenant.id, userId))) };
  });
}

/** Every approval of a pay period, with the pay and rates it was approved on. */
export async function periodApprovalsAction(slug: string, raw: unknown): Promise<ActionResult<PeriodApprovals>> {
  return run(async () => {
    const ctx = await requireView(slug, 'payroll.manage');
    const p = periodInput.safeParse(raw);
    if (!p.success) return { ok: false, error: 'Unknown pay period.' };
    return { ok: true, data: JSON.parse(JSON.stringify(await periodApprovals(db, ctx.tenant.id, p.data))) };
  });
}

/** Pay a short day-rate day or not, always with a note (owner / admin). */
export async function reviewShortDayAction(slug: string, raw: unknown): Promise<ActionResult> {
  return run(async () => {
    const ctx = await requirePermission(slug, 'payroll.manage');
    const p = z.object({ userId: z.string().min(1).max(100), date, decision: z.enum(['pay', 'no_pay']), note: z.string().max(500) }).safeParse(raw);
    if (!p.success) return { ok: false, error: 'Unknown day.' };
    await reviewShortDay(db, ctx.tenant.id, ctx.actor, p.data.userId, p.data.date, p.data.decision, p.data.note);
    return { ok: true, message: p.data.decision === 'pay' ? 'Approved: the day is paid.' : 'Saved: the day is not paid.' };
  });
}

export type ShortDayHistory = Awaited<ReturnType<typeof shortDayHistory>>;

export async function shortDayHistoryAction(slug: string, userId: string, day: string): Promise<ActionResult<ShortDayHistory>> {
  return run(async () => {
    const ctx = await requireView(slug, 'payroll.manage');
    if (!userId || userId.length > 100 || !date.safeParse(day).success) return { ok: false, error: 'Unknown day.' };
    return { ok: true, data: JSON.parse(JSON.stringify(await shortDayHistory(db, ctx.tenant.id, userId, day))) };
  });
}

export async function approvePeriodAction(slug: string, raw: unknown): Promise<ActionResult> {
  return run(async () => {
    const ctx = await requirePermission(slug, 'payroll.manage');
    const p = periodInput.safeParse(raw);
    if (!p.success) return { ok: false, error: 'Unknown pay period.' };
    await approvePeriod(db, ctx.tenant.id, ctx.actor, p.data);
    return { ok: true, message: 'Pay period approved and locked.' };
  });
}

export async function reopenPeriodAction(slug: string, raw: unknown, reason: string): Promise<ActionResult> {
  return run(async () => {
    const ctx = await requirePermission(slug, 'payroll.manage');
    const p = periodInput.safeParse(raw);
    if (!p.success) return { ok: false, error: 'Unknown pay period.' };
    await reopenPeriod(db, ctx.tenant.id, ctx.actor, p.data, String(reason ?? ''));
    return { ok: true, message: 'Pay period reopened.' };
  });
}

export async function revokeDeviceAction(slug: string, deviceId: string): Promise<ActionResult> {
  return run(async () => {
    const ctx = await requirePermission(slug, 'payroll.manage');
    if (!uuid.safeParse(deviceId).success) return { ok: false, error: 'Unknown phone.' };
    await revokeCoachDevice(db, ctx.tenant.id, ctx.actor, deviceId);
    return { ok: true, message: 'Phone removed.' };
  });
}
