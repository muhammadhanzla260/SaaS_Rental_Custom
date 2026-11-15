/**
 * C1 exit: 30+ golden quotes in AED plus OMR 3-decimal cases. Every expected number is worked out by
 * hand in the comment next to it, so a change in the engine shows up as a failing, explainable line.
 * Plans are the Dubai standard and Muscat presets (VAT 5%; inclusive in the UAE, exclusive in Oman).
 */
import { describe, expect, it } from 'vitest';
import { toMajorString } from '@rental/kernel';
import { PRESETS } from './presets';
import { bestBlocks, mileageCharge, quoteRental, rentalLength, type RatePlan } from './pricing';

const AED = (code: string): RatePlan => ({ ...PRESETS.dubai_standard!.classes.find((c) => c.code === code)!.ratePlan, currency: 'AED' });
const OMR = (code: string): RatePlan => ({ ...PRESETS.muscat!.classes.find((c) => c.code === code)!.ratePlan, currency: 'OMR' });
const UAE = { graceMinutes: 29, lateHoursMax: 2, taxRateBp: 500, taxInclusive: true };
const OMAN = { graceMinutes: 29, lateHoursMax: 2, taxRateBp: 500, taxInclusive: false };
const at = (day: number, hh: number, mm = 0) => new Date(Date.UTC(2026, 11, day, hh - 4, mm)); // Dubai wall time (UTC+4), December 2026

// ECON: daily 99.00, weekly 599.00, monthly 1,799.00 (AED, minor units ×100).
const econCases: [string, number, number][] = [
  // [label, days, expected base in fils]
  ['1 day', 1, 9900],
  ['2 days', 2, 19800],
  ['4 days (weekly not before 5)', 4, 39600],
  ['5 days daily is cheaper than a week', 5, 49500],
  ['6 days daily 594 < week 599', 6, 59400],
  ['7 days = 1 week', 7, 59900],
  ['8 days = week + day', 8, 69800],
  ['10 days = week + 3 days', 10, 89600],
  ['13 days = week + 6 days', 13, 119300],
  ['14 days = 2 weeks', 14, 119800],
  ['20 days = 2 weeks + 6 days', 20, 179200],
  ['27 days = 3 weeks + 6 days (no monthly before 28)', 27, 239100],
  ['28 days = 1 month (cheaper than 27 days)', 28, 179900],
  ['30 days = 1 month', 30, 179900],
  ['31 days = month + day', 31, 189800],
  ['35 days = month + 5 days', 35, 229400],
  ['37 days = month + week', 37, 239800],
  ['60 days = 2 months', 60, 359800],
];

describe('golden quotes, AED (Dubai standard, VAT 5% inclusive)', () => {
  for (const [label, days, expected] of econCases) {
    it(`ECON ${label}: AED ${(expected / 100).toFixed(2)}`, () => {
      expect(bestBlocks(AED('ECON'), days).cost).toBe(expected);
    });
  }

  it('3 days ECON: total 297.00, VAT inside 14.14 (297 × 5/105 = 14.142…)', () => {
    const q = quoteRental({ plan: AED('ECON'), pickupAt: at(1, 10), returnAt: at(4, 10), terms: UAE });
    expect(q.total.amount).toBe(29700);
    expect(q.tax.amount).toBe(1414);
    expect(q.length).toMatchObject({ days: 3, lateHours: 0, extraDays: 3 });
    expect(q.includedKm).toBe(750); // 250 × 3
  });

  it('return 29 minutes late is free (grace)', () => {
    const q = quoteRental({ plan: AED('ECON'), pickupAt: at(1, 10), returnAt: at(4, 10, 29), terms: UAE });
    expect(q.total.amount).toBe(29700);
  });

  it('30 minutes late: 1 started hour at a quarter day (99/4 = 24.75) → 321.75', () => {
    const q = quoteRental({ plan: AED('ECON'), pickupAt: at(1, 10), returnAt: at(4, 10, 30), terms: UAE });
    expect(q.length.lateHours).toBe(1);
    expect(q.total.amount).toBe(32175);
  });

  it('2 hours late: 2 hours → 297 + 49.50 = 346.50', () => {
    const q = quoteRental({ plan: AED('ECON'), pickupAt: at(1, 10), returnAt: at(4, 12), terms: UAE });
    expect(q.total.amount).toBe(34650);
  });

  it('2 h 01 min late: a full extra day → 4 days = 396.00', () => {
    const q = quoteRental({ plan: AED('ECON'), pickupAt: at(1, 10), returnAt: at(4, 12, 1), terms: UAE });
    expect(q.length).toMatchObject({ days: 4, lateHours: 0 });
    expect(q.total.amount).toBe(39600);
  });

  it('under 24 hours is one day', () => {
    const q = quoteRental({ plan: AED('ECON'), pickupAt: at(1, 10), returnAt: at(1, 18), terms: UAE });
    expect(q.total.amount).toBe(9900);
  });

  it('extras have no grace: 3 days + 20 min → car 3 days, child seat 4 days (4 × 25 = 100)', () => {
    const q = quoteRental({ plan: AED('ECON'), pickupAt: at(1, 10), returnAt: at(4, 10, 20), terms: UAE, extras: [PRESETS.dubai_standard!.extras[0]!] });
    expect(q.lines.find((l) => l.code === 'CHILD_SEAT')!.amount.amount).toBe(10000);
    expect(q.total.amount).toBe(39700);
  });

  it('child seat capped at AED 250 for 14 days (14 × 25 = 350 → 250), two seats = 500', () => {
    const q = quoteRental({ plan: AED('ECON'), pickupAt: at(1, 10), returnAt: at(15, 10), terms: UAE, extras: [{ ...PRESETS.dubai_standard!.extras[0]!, quantity: 2 }] });
    expect(q.lines.find((l) => l.code === 'CHILD_SEAT')!.amount.amount).toBe(50000);
    expect(q.total.amount).toBe(119800 + 50000);
  });

  it('Oman cover is per rental (300.00 flat)', () => {
    const q = quoteRental({ plan: AED('ECON'), pickupAt: at(1, 10), returnAt: at(8, 10), terms: UAE, extras: [PRESETS.dubai_standard!.extras[3]!] });
    expect(q.total.amount).toBe(59900 + 30000);
  });

  it('SUV 3 days with CDW (35/day) and 10% discount on rental + protection: 597 + 105 − 70.20 = 631.80', () => {
    const q = quoteRental({ plan: AED('SUV'), pickupAt: at(1, 10), returnAt: at(4, 10), terms: UAE, protection: PRESETS.dubai_standard!.protection[0]!, discountBp: 1000 });
    expect(q.discount.amount).toBe(7020);
    expect(q.total.amount).toBe(63180);
    expect(q.tax.amount).toBe(3009); // 631.80 × 5/105 = 30.0857 → 30.09
  });

  it('delivery fee (AED 50) and airport fee (AED 50) are taxable fees', () => {
    const q = quoteRental({ plan: AED('ECON'), pickupAt: at(1, 10), returnAt: at(2, 10), terms: UAE, fees: [{ code: 'DELIVERY', label: 'Delivery', amount: 5000 }, { code: 'AIRPORT', label: 'Airport', amount: 5000 }] });
    expect(q.total.amount).toBe(19900);
    expect(q.tax.amount).toBe(948); // 199 × 5/105 = 9.476 → 9.48
  });

  it('a non-taxable pass-through fee adds no VAT', () => {
    const q = quoteRental({ plan: AED('ECON'), pickupAt: at(1, 10), returnAt: at(2, 10), terms: UAE, fees: [{ code: 'TRAFFIC_FINE', label: 'Fine', amount: 20000, taxable: false }] });
    expect(q.total.amount).toBe(29900);
    expect(q.tax.amount).toBe(471); // only on 99.00: 4.714 → 4.71
  });

  it('PREM 31 days: month + day = 8,999 + 499 = 9,498.00; 4,500 + 250 km included', () => {
    const q = quoteRental({ plan: AED('PREM'), pickupAt: at(1, 10), returnAt: at(32, 10), terms: UAE });
    expect(q.blocks).toEqual({ months: 1, weeks: 0, days: 1 });
    expect(q.total.amount).toBe(949800);
    expect(q.includedKm).toBe(4750);
  });

  it('excess km: 750 included, 912 driven → 162 km × 0.75 = 121.50', () => {
    const q = quoteRental({ plan: AED('ECON'), pickupAt: at(1, 10), returnAt: at(4, 10), terms: UAE });
    expect(mileageCharge(AED('ECON'), q.includedKm, 912).amount.amount).toBe(12150);
    expect(mileageCharge(AED('ECON'), q.includedKm, 700).excessKm).toBe(0);
  });

  it('deposit is carried, never added to the price', () => {
    const q = quoteRental({ plan: AED('ECON'), pickupAt: at(1, 10), returnAt: at(2, 10), terms: UAE, deposit: 100000 });
    expect(q.total.amount).toBe(9900);
    expect(q.deposit.amount).toBe(100000);
  });

  it('refuses impossible input', () => {
    expect(() => quoteRental({ plan: AED('ECON'), pickupAt: at(2, 10), returnAt: at(1, 10), terms: UAE })).toThrow(/after pickup/);
    expect(() => quoteRental({ plan: { ...AED('ECON'), daily: 99.5 }, pickupAt: at(1, 10), returnAt: at(2, 10) })).toThrow(/minor units/);
    expect(() => quoteRental({ plan: AED('ECON'), pickupAt: at(1, 10), returnAt: at(2, 10), extras: [{ code: 'X', label: 'X', price: 1, per: 'rental', quantity: 0 }] })).toThrow();
  });
});

describe('golden quotes, OMR 3 decimals (Muscat, VAT 5% exclusive)', () => {
  it('3 days economy: 37.500 + VAT 1.875 = 39.375', () => {
    const q = quoteRental({ plan: OMR('ECON'), pickupAt: at(1, 9), returnAt: at(4, 9), terms: OMAN });
    expect(toMajorString(q.taxable)).toBe('37.500');
    expect(toMajorString(q.tax)).toBe('1.875');
    expect(toMajorString(q.total)).toBe('39.375');
  });

  it('6 days: tie between 6 daily and a week (75.000) prices as the week', () => {
    const b = bestBlocks(OMR('ECON'), 6);
    expect(b).toMatchObject({ cost: 75000, weeks: 1, days: 0 });
  });

  it('excess 150 km × 0.070 = 10.500', () => {
    const q = quoteRental({ plan: OMR('ECON'), pickupAt: at(1, 9), returnAt: at(4, 9), terms: OMAN });
    expect(q.includedKm).toBe(600);
    expect(toMajorString(mileageCharge(OMR('ECON'), q.includedKm, 750).amount)).toBe('10.500');
  });

  it('young driver 5.000/day × 3 + VAT: (37.500 + 15.000) × 1.05 = 55.125', () => {
    const q = quoteRental({ plan: OMR('ECON'), pickupAt: at(1, 9), returnAt: at(4, 9), terms: OMAN, fees: [{ code: 'YOUNG_DRIVER', label: 'Young driver', amount: 15000 }] });
    expect(toMajorString(q.total)).toBe('55.125');
  });

  it('CDW 3.000/day and 10% off rental + protection: 46.500 − 4.650 = 41.850; VAT 2.093 (2.0925 → half up); total 43.943', () => {
    const q = quoteRental({ plan: OMR('ECON'), pickupAt: at(1, 9), returnAt: at(4, 9), terms: OMAN, protection: PRESETS.muscat!.protection[0]!, discountBp: 1000 });
    expect(toMajorString(q.discount)).toBe('4.650');
    expect(toMajorString(q.taxable)).toBe('41.850');
    expect(toMajorString(q.tax)).toBe('2.093');
    expect(toMajorString(q.total)).toBe('43.943');
  });

  it('late 1 h on 4x4: 45.000 / 4 = 11.250 per hour', () => {
    const q = quoteRental({ plan: OMR('4X4'), pickupAt: at(1, 9), returnAt: at(2, 9, 45), terms: OMAN });
    expect(toMajorString(q.lines.find((l) => l.kind === 'late')!.amount)).toBe('11.250');
    expect(toMajorString(q.total)).toBe('59.063'); // (45.000 + 11.250) × 1.05 = 59.0625 → 59.063
  });
});

describe('rental length', () => {
  it('counts across a month boundary and rejects bad times', () => {
    expect(rentalLength('2026-12-30T08:00:00Z', '2027-01-02T08:00:00Z', { graceMinutes: 29, lateHoursMax: 2 }).days).toBe(3);
    expect(() => rentalLength('nope', '2027-01-02T08:00:00Z', { graceMinutes: 29, lateHoursMax: 2 })).toThrow();
  });
});
