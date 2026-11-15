/**
 * Reference cases R1–R8 (C1 exit). Whole booking quotes through settings layers, country packs, preset
 * rules and the rate engine. Written up for people in docs/car-rental/reference-cases.md.
 */
import { describe, expect, it } from 'vitest';
import { explainSource, verifySnapshot, type LayerValue } from '@rental/kernel';
import { quoteBooking, type BookingQuoteInput, type DriverFacts } from './booking-quote';
import { PRESETS, type Preset } from './presets';

const at = (day: number, hh: number) => new Date(Date.UTC(2026, 11, day, hh - 4));

function layersFor(preset: Preset, classCode: string, extra: Record<string, LayerValue[]> = {}): Record<string, LayerValue[]> {
  const out: Record<string, LayerValue[]> = {};
  for (const [k, v] of Object.entries(preset.settings)) (out[k] ??= []).push({ level: 'workspace', value: v, setBy: 'preset' });
  const cls = preset.classes.find((c) => c.code === classCode)!;
  for (const [k, v] of Object.entries(cls.settings)) (out[k] ??= []).push({ level: 'vehicle_class', value: v, refLabel: cls.name });
  for (const [k, v] of Object.entries(extra)) (out[k] ??= []).push(...v);
  return out;
}

function book(presetCode: string, classCode: string, days: number, drivers: DriverFacts[], more: Partial<BookingQuoteInput> = {}) {
  const preset = PRESETS[presetCode]!;
  const cls = preset.classes.find((c) => c.code === classCode)!;
  return quoteBooking({
    country: preset.country,
    plan: { ...cls.ratePlan, currency: preset.currency },
    vehicle: { classCode },
    pickupAt: at(1, 10),
    returnAt: at(1 + days, 10),
    drivers,
    rules: preset.rules,
    layers: layersFor(preset, classCode),
    ...more,
  });
}

const resident = (age: number, more: Partial<DriverFacts> = {}): DriverFacts => ({ age, primary: true, resident: true, licenceCountry: 'AE', ...more });
const visitor = (age: number, licenceCountry: string, more: Partial<DriverFacts> = {}): DriverFacts => ({ age, primary: true, resident: false, licenceCountry, ...more });

describe('reference cases', () => {
  it('R1 Dubai resident, 30, economy 3 days at the branch: allowed, Emirates ID + UAE licence by hand-over, AED 297.00, deposit 1,000', () => {
    const r = book('dubai_standard', 'ECON', 3, [resident(30)]);
    expect(r.outcome.decision).toBe('allow');
    expect(r.outcome.requirements.map((x) => `${x.key}@${x.by}`)).toEqual(['emirates_id@handover', 'uae_licence@handover']);
    expect(r.quote.total.amount).toBe(29700);
    expect(r.quote.deposit.amount).toBe(100000);
    expect(r.provenance['cars.deposit_amount']).toMatchObject({ level: 'vehicle_class', refLabel: 'Economy' });
  });

  it('R2 Visitor with an Indian licence, 28, SUV 5 days: IDP, passport and visa by hand-over; 5 × 199 = 995.00', () => {
    const r = book('dubai_standard', 'SUV', 5, [visitor(28, 'IN')]);
    expect(r.outcome.decision).toBe('allow');
    expect(r.outcome.requirements.map((x) => x.key).sort()).toEqual(['idp', 'passport', 'visa']);
    expect(r.outcome.requirements.every((x) => x.by === 'handover')).toBe(true);
    expect(r.quote.total.amount).toBe(99500);
  });

  it('R3 Visitor with a UK licence: no IDP needed', () => {
    const r = book('dubai_standard', 'ECON', 2, [visitor(40, 'GB')]);
    expect(r.outcome.requirements).toEqual([]);
    expect(r.quote.total.amount).toBe(19800);
  });

  it('R4 Resident aged 23 in economy (minimum 21): young driver 30/day × 3 → 297 + 90 = 387.00', () => {
    const r = book('dubai_standard', 'ECON', 3, [resident(23)]);
    expect(r.outcome.decision).toBe('allow');
    expect(r.quote.lines.find((l) => l.code.startsWith('YOUNG_DRIVER'))!.amount.amount).toBe(9000);
    expect(r.quote.total.amount).toBe(38700);
  });

  it('R5 Driver aged 22 in Premium (class minimum 23): denied', () => {
    const r = book('dubai_standard', 'PREM', 2, [resident(22)]);
    expect(r.outcome.decision).toBe('deny');
    expect(r.outcome.denies[0]!.reason).toMatch(/minimum age/);
  });

  it('R6 Dubai luxury, driver aged 24 in a Range Rover (class minimum 23): needs manager approval; AED 5,000 deposit; booked as the vehicle', () => {
    const r = book('dubai_luxury', 'LUX', 2, [resident(24)], { stage: 'confirm' });
    expect(r.outcome.decision).toBe('approval');
    expect(r.outcome.approvals[0]).toMatchObject({ role: 'manager' });
    expect(r.settings['cars.deposit_amount']).toBe(500000);
    expect(r.settings['cars.booked_as']).toBe('vehicle');
    expect(r.quote.total.amount).toBe(299800); // 2 × 1,499.00
  });

  it('R7 Two drivers, 3 days economy: additional driver 25/day × 3 = 75 → 372.00; a second young driver pays the young fee too', () => {
    const r = book('dubai_standard', 'ECON', 3, [resident(35), resident(30, { primary: false })]);
    expect(r.quote.total.amount).toBe(37200);
    const two = book('dubai_standard', 'ECON', 3, [resident(23), resident(22, { primary: false })]);
    // young: 2 drivers × 90; additional: 75 → 297 + 180 + 75 = 552
    expect(two.quote.total.amount).toBe(55200);
  });

  it('R8 Monthly UAE, 31 days economy: month + day = 1,499 + 99 = 1,598.00; 4,650 km; a branch deposit override wins; the law caps deposit hold at 30 days', () => {
    const preset = PRESETS.monthly_uae!;
    const r = quoteBooking({
      country: 'AE',
      plan: { ...preset.classes[0]!.ratePlan, currency: 'AED' },
      vehicle: { classCode: 'ECON' },
      pickupAt: at(1, 10),
      returnAt: at(32, 10),
      drivers: [resident(33)],
      rules: preset.rules,
      layers: layersFor(preset, 'ECON', {
        'cars.deposit_amount': [{ level: 'branch', value: 200000, refLabel: 'Dubai Marina', setBy: 'Sara' }],
        'cars.deposit_release_days': [{ level: 'branch', value: 45, refLabel: 'Dubai Marina' }],
      }),
    });
    expect(r.quote.total.amount).toBe(159800);
    expect(r.quote.includedKm).toBe(4650);
    expect(r.quote.deposit.amount).toBe(200000);
    expect(explainSource(r.provenance['cars.deposit_amount'] as never)).toBe('from branch Dubai Marina');
    expect(r.settings['cars.deposit_release_days']).toBe(30);
    expect(r.provenance['cars.deposit_release_days']).toMatchObject({ level: 'country', clamped: true });
    expect(verifySnapshot(r.snapshot)).toBe(true);
    // Same terms → same hash, whenever it is taken.
    const again = quoteBooking({ ...({} as BookingQuoteInput), country: 'AE', plan: { ...preset.classes[0]!.ratePlan, currency: 'AED' }, vehicle: { classCode: 'ECON' }, pickupAt: at(1, 10), returnAt: at(32, 10), drivers: [resident(33)], rules: preset.rules, layers: layersFor(preset, 'ECON', { 'cars.deposit_amount': [{ level: 'branch', value: 200000 }], 'cars.deposit_release_days': [{ level: 'branch', value: 45 }] }) });
    expect(again.snapshot.hash).toBe(r.snapshot.hash);
  });
});
