/**
 * What a return costs on top of the booking (pure). From the terms locked at confirm and what was
 * recorded at hand-over and return:
 *   extra km     km driven over the allowance × the excess rate (unlimited plans: none)
 *   late return  free within the grace; then each started hour (hourly rate, or a quarter of the daily),
 *                up to the late-hours limit; beyond it, each started day at the daily rate
 *   fuel         each eighth below the hand-over level × the per-eighth charge
 *   damage       new damage with an amount set by staff (0 = assessed later, not charged now)
 * Amounts are minor units of the booking currency; the result lists lines a tax invoice can carry.
 */
import { money, multiplyRatio } from '@rental/kernel';

export type ReturnTerms = {
  currency: string;
  daily: number;
  hourly?: number | null;
  kmPerDay: number | null;
  kmPerMonth?: number | null;
  excessPerKm: number;
  graceMinutes: number;
  lateHoursMax: number;
  fuelPerEighth: number;
  /** Charged days on the booking (the km allowance follows them). */
  days: number;
};

export type ReturnFacts = {
  bookedReturnAt: Date | string;
  returnedAt: Date | string;
  kmOut: number;
  kmIn: number;
  fuelOut: number;
  fuelIn: number;
  newDamage: { zone: string; kind: string; amount: number }[];
};

export type SettlementLine = { code: string; label: string; quantity: number; unit: number | null; amount: number; taxable: boolean };
export type Settlement = {
  driven: number; included: number | null; extraKm: number; minutesLate: number; lateHours: number; lateDays: number; fuelShort: number;
  lines: SettlementLine[]; total: number;
};

export class SettlementError extends Error {}

export function settleReturn(t: ReturnTerms, f: ReturnFacts): Settlement {
  if (f.kmIn < f.kmOut) throw new SettlementError(`The return odometer (${f.kmIn}) is lower than at hand-over (${f.kmOut}).`);
  if (f.fuelIn < 0 || f.fuelIn > 8 || f.fuelOut < 0 || f.fuelOut > 8) throw new SettlementError('Fuel is recorded in eighths, 0 to 8.');
  const lines: SettlementLine[] = [];

  // Distance.
  const driven = f.kmIn - f.kmOut;
  const included = t.kmPerDay == null && t.kmPerMonth == null
    ? null
    : t.kmPerMonth != null && t.days >= 28
      ? Math.ceil((t.kmPerMonth * t.days) / 30)
      : (t.kmPerDay ?? 0) * t.days;
  const extraKm = included == null ? 0 : Math.max(0, driven - included);
  if (extraKm && t.excessPerKm) lines.push({ code: 'EXTRA_KM', label: `Extra distance · ${extraKm.toLocaleString('en-US')} km over ${included!.toLocaleString('en-US')} km`, quantity: extraKm, unit: t.excessPerKm, amount: extraKm * t.excessPerKm, taxable: true });

  // Late return.
  const minutesLate = Math.max(0, Math.round((new Date(f.returnedAt).getTime() - new Date(f.bookedReturnAt).getTime()) / 60_000));
  let lateHours = 0;
  let lateDays = 0;
  if (minutesLate > t.graceMinutes) {
    const hours = Math.ceil(minutesLate / 60);
    if (hours <= t.lateHoursMax) {
      lateHours = hours;
      const hourly = t.hourly ?? multiplyRatio(money(t.daily, t.currency), 1, 4).amount;
      lines.push({ code: 'LATE_HOURS', label: `Late return · ${hours} h`, quantity: hours, unit: hourly, amount: hourly * hours, taxable: true });
    } else {
      lateDays = Math.ceil(minutesLate / 1440);
      lines.push({ code: 'LATE_DAYS', label: `Late return · ${lateDays} extra day${lateDays === 1 ? '' : 's'}`, quantity: lateDays, unit: t.daily, amount: t.daily * lateDays, taxable: true });
    }
  }

  // Fuel.
  const fuelShort = Math.max(0, f.fuelOut - f.fuelIn);
  if (fuelShort && t.fuelPerEighth) lines.push({ code: 'FUEL', label: `Fuel · ${fuelShort}/8 of a tank`, quantity: fuelShort, unit: t.fuelPerEighth, amount: fuelShort * t.fuelPerEighth, taxable: true });

  // New damage with an agreed amount.
  for (const d of f.newDamage) {
    if (!Number.isSafeInteger(d.amount) || d.amount < 0) throw new SettlementError('Damage amounts are whole minor units, not negative.');
    if (d.amount > 0) lines.push({ code: 'DAMAGE', label: `Damage · ${d.zone} ${d.kind}`, quantity: 1, unit: d.amount, amount: d.amount, taxable: true });
  }

  return { driven, included, extraKm, minutesLate, lateHours, lateDays, fuelShort, lines, total: lines.reduce((s, l) => s + l.amount, 0) };
}
