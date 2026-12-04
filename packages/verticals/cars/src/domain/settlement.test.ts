import { describe, expect, it } from 'vitest';
import { settleReturn, SettlementError, type ReturnTerms } from './settlement';

// Dubai standard economy: AED 99/day, 250 km/day, AED 0.20/km over, 29 min grace, 2 late hours, AED 30 per eighth.
const T: ReturnTerms = { currency: 'AED', daily: 9900, kmPerDay: 250, excessPerKm: 20, graceMinutes: 29, lateHoursMax: 2, fuelPerEighth: 3000, days: 3 };
const at = (h: number, m = 0) => new Date(Date.UTC(2027, 0, 13, h - 4, m));
const base = { bookedReturnAt: at(10), returnedAt: at(10), kmOut: 10_000, kmIn: 10_500, fuelOut: 8, fuelIn: 8, newDamage: [] };

describe('settleReturn', () => {
  it('on time, within the allowance, same fuel: nothing to pay', () => {
    const s = settleReturn(T, base);
    expect(s.lines).toEqual([]);
    expect(s.total).toBe(0);
    expect(s.included).toBe(750);
  });

  it('extra km over the allowance', () => {
    const s = settleReturn(T, { ...base, kmIn: 10_812 });
    expect(s.extraKm).toBe(62);
    expect(s.lines).toEqual([{ code: 'EXTRA_KM', label: 'Extra distance · 62 km over 750 km', quantity: 62, unit: 20, amount: 1240, taxable: true }]);
  });

  it('unlimited km never charges distance', () => {
    expect(settleReturn({ ...T, kmPerDay: null }, { ...base, kmIn: 20_000 }).lines).toEqual([]);
  });

  it('late: free within the grace; hourly (a quarter of the daily) up to the limit; days beyond', () => {
    expect(settleReturn(T, { ...base, returnedAt: at(10, 29) }).lines).toEqual([]);
    const h = settleReturn(T, { ...base, returnedAt: at(11, 10) }); // 70 min → 2 started hours
    expect(h.lines).toEqual([{ code: 'LATE_HOURS', label: 'Late return · 2 h', quantity: 2, unit: 2475, amount: 4950, taxable: true }]);
    const d = settleReturn(T, { ...base, returnedAt: at(13, 0) }); // 3 h > 2 h limit → 1 day
    expect(d.lines).toEqual([{ code: 'LATE_DAYS', label: 'Late return · 1 extra day', quantity: 1, unit: 9900, amount: 9900, taxable: true }]);
    expect(settleReturn(T, { ...base, returnedAt: new Date(at(10).getTime() + 26 * 3_600_000) }).lateDays).toBe(2);
  });

  it('an hourly rate on the plan is used when there is one', () => {
    expect(settleReturn({ ...T, hourly: 2000 }, { ...base, returnedAt: at(11) }).total).toBe(2000);
  });

  it('fuel: each missing eighth; returned with more fuel is not credited', () => {
    expect(settleReturn(T, { ...base, fuelIn: 5 }).lines[0]).toMatchObject({ code: 'FUEL', quantity: 3, amount: 9000 });
    expect(settleReturn(T, { ...base, fuelOut: 4, fuelIn: 8 }).lines).toEqual([]);
  });

  it('new damage with an amount is charged; 0 means assessed later', () => {
    const s = settleReturn(T, { ...base, newDamage: [{ zone: 'rear bumper', kind: 'dent', amount: 45000 }, { zone: 'wheels', kind: 'scuff', amount: 0 }] });
    expect(s.lines).toEqual([{ code: 'DAMAGE', label: 'Damage · rear bumper dent', quantity: 1, unit: 45000, amount: 45000, taxable: true }]);
  });

  it('everything together adds up; monthly allowance for long rentals', () => {
    const s = settleReturn(T, { ...base, kmIn: 10_812, returnedAt: at(11, 10), fuelIn: 6 });
    expect(s.total).toBe(1240 + 4950 + 6000);
    expect(settleReturn({ ...T, kmPerMonth: 4000, days: 30 }, { ...base, kmIn: 14_100 }).extraKm).toBe(100);
  });

  it('refuses an odometer lower than at hand-over, and fuel outside 0–8', () => {
    expect(() => settleReturn(T, { ...base, kmIn: 9_999 })).toThrow(SettlementError);
    expect(() => settleReturn(T, { ...base, fuelIn: 9 })).toThrow(/eighths/);
  });
});
