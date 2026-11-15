/**
 * A booking quote: settings resolved through the layers, rules evaluated for this booking, rule fees
 * fed into the rate engine. One pure function, used for the live quote, the authoritative quote at
 * each gate, and the rule test bench.
 */
import { evaluateRules, takeSnapshot, type LayerValue, type Outcome, type PolicySnapshot, type Rule, type Stage } from '@rental/kernel';
import { quoteRental, rentalLength, type Extra, type Fee, type Protection, type Quote, type RatePlan } from './pricing';
import { carsSettings, countryLayer, type CountryCode } from './settings';

export type DriverFacts = {
  id?: string;
  age: number;
  primary: boolean;
  resident: boolean;
  licenceCountry: string;
  /** Verified from a document (only verified facts count at hand-over). */
  verified?: boolean;
};

export type BookingQuoteInput = {
  country: CountryCode;
  plan: RatePlan;
  vehicle: { classCode: string; modelCode?: string; vehicleId?: string };
  pickupAt: Date | string;
  returnAt: Date | string;
  pickupKind?: 'branch' | 'delivery' | 'airport';
  channel?: string;
  drivers: DriverFacts[];
  extras?: Extra[];
  protection?: Protection | null;
  /** Logistics fees already priced (delivery zone, one-way matrix). */
  logistics?: Fee[];
  discountBp?: number;
  /** Stored layers per setting key (workspace, branch, class, booking). */
  layers?: Readonly<Record<string, readonly LayerValue[]>>;
  rules: readonly Rule[];
  stage?: Stage;
};

export type BookingQuote = {
  quote: Quote;
  outcome: Outcome;
  settings: Record<string, unknown>;
  /** Which level each setting came from, for "AED 3,000, from class Luxury". */
  provenance: Record<string, { level: string; refLabel?: string; clamped?: boolean }>;
  /** The terms this booking would be sold under (locked at confirm). */
  snapshot: PolicySnapshot<{ plan: RatePlan; settings: Record<string, unknown>; rules: string[] }>;
};

export function quoteBooking(input: BookingQuoteInput): BookingQuote {
  const resolved = carsSettings.resolveAll(
    Object.fromEntries(carsSettings.list().map((d) => [d.key, [...countryLayer(input.country, d.key), ...(input.layers?.[d.key] ?? [])]])),
  );
  const settings: Record<string, unknown> = {};
  const provenance: BookingQuote['provenance'] = {};
  for (const [k, r] of Object.entries(resolved)) {
    settings[k] = r.value;
    provenance[k] = { level: r.level, refLabel: r.refLabel, clamped: !!r.clamped };
  }

  const terms = {
    graceMinutes: settings['cars.grace_minutes'] as number,
    lateHoursMax: settings['cars.late_hours_max'] as number,
    taxRateBp: settings['cars.vat_bp'] as number,
    taxInclusive: settings['cars.prices_include_vat'] as boolean,
  };
  const length = rentalLength(input.pickupAt, input.returnAt, terms, input.plan.minDays ?? 1);
  const plan: RatePlan = {
    ...input.plan,
    kmPerDay: input.plan.kmPerDay !== undefined ? input.plan.kmPerDay : (settings['cars.km_per_day'] as number | null),
    kmPerMonth: input.plan.kmPerMonth !== undefined ? input.plan.kmPerMonth : (settings['cars.km_per_month'] as number | null),
    excessPerKm: input.plan.excessPerKm ?? (settings['cars.excess_per_km'] as number),
  };

  const facts = {
    booking: { days: length.days, extraDays: length.extraDays, pickupKind: input.pickupKind ?? 'branch', channel: input.channel ?? 'counter', drivers: input.drivers.length },
    vehicle: { class: input.vehicle.classCode, model: input.vehicle.modelCode, id: input.vehicle.vehicleId, minDriverAge: settings['cars.min_driver_age'] },
    settings: {
      youngDriverAge: settings['cars.young_driver_age'],
      maxDriverAge: settings['cars.max_driver_age'],
      youngDriverFeePerDay: settings['cars.young_driver_fee_per_day'],
      additionalDriverFeePerDay: settings['cars.additional_driver_fee_per_day'],
    },
    drivers: input.drivers.map((d, i) => ({ ...d, id: d.id ?? `driver-${i + 1}` })),
  };
  const outcome = evaluateRules(input.rules, facts, { stage: input.stage });
  const ruleFees: Fee[] = outcome.fees.map((f) => ({
    code: f.subject.kind === 'driver' ? `${f.code}:${f.subject.id ?? f.subject.index}` : f.code,
    label: f.subject.kind === 'driver' && input.drivers.length > 1 ? `${f.label} (driver ${f.subject.index + 1})` : f.label,
    amount: f.total,
    taxable: f.taxable,
  }));

  const quote = quoteRental({
    plan,
    pickupAt: input.pickupAt,
    returnAt: input.returnAt,
    terms,
    extras: input.extras,
    protection: input.protection,
    fees: [...ruleFees, ...(input.logistics ?? [])],
    discountBp: input.discountBp,
    deposit: settings['cars.deposit_amount'] as number,
  });

  const locking = Object.fromEntries(carsSettings.lockingKeys().map((k) => [k, settings[k]]));
  const snapshot = takeSnapshot({ plan, settings: locking, rules: outcome.fired });
  return { quote, outcome, settings, provenance, snapshot };
}
