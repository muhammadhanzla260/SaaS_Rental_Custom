/**
 * Car rental rate engine (plan section 6/7, C1). Pure: the same function prices the live quote in the
 * browser and the authoritative quote on the server. All amounts are minor units of the plan's currency
 * (OMR has 3 decimals), and every rounding goes through @rental/kernel money.
 *
 * Rental length
 *  - A rental day is 24 hours from pickup. Lateness within the grace (default 29 min) is free.
 *  - Beyond the grace, up to `lateHoursMax` (default 2 h) is charged per started hour at the hourly
 *    rate; beyond that a full extra day is charged.
 *  - Extras and protection have no grace: they count every started 24 h.
 *
 * Base price: the cheapest mix of monthly (30-day), weekly (7-day) and daily blocks, where a block may
 * cover fewer days than its length (6 days priced as a week when that is cheaper). Monthly blocks apply
 * from `monthlyFromDays` (default 28), weekly from `weeklyFromDays` (default 5).
 *
 * Distance: unlimited, or kmPerDay × days, or kmPerMonth per monthly block plus kmPerDay for the rest.
 */
import { add, exponentOf, money, multiply, multiplyRatio, percentBp, percentLabel, sum, taxOf, zero, type Money } from '@rental/kernel';

export type RatePlan = {
  code: string;
  currency: string;
  /** Minor units. */
  daily: number;
  weekly?: number | null;
  monthly?: number | null;
  /** Per started hour of lateness beyond the grace; defaults to a quarter of the daily rate. */
  hourly?: number | null;
  /** null = unlimited. */
  kmPerDay?: number | null;
  /** Allowance per monthly block (UAE monthly: 4,500 km). Falls back to kmPerDay × 30. */
  kmPerMonth?: number | null;
  /** Minor units per km over the allowance. */
  excessPerKm?: number;
  minDays?: number;
  weeklyFromDays?: number;
  monthlyFromDays?: number;
};

export type PricingTerms = {
  graceMinutes: number;
  lateHoursMax: number;
  /** VAT in basis points (500 = 5%). */
  taxRateBp: number;
  /** UAE prices are shown VAT-inclusive. */
  taxInclusive: boolean;
};

export const DEFAULT_TERMS: PricingTerms = { graceMinutes: 29, lateHoursMax: 2, taxRateBp: 0, taxInclusive: false };

export type Extra = {
  code: string;
  label: string;
  /** Minor units per unit (per day or per rental). */
  price: number;
  per: 'day' | 'rental';
  quantity?: number;
  /** Most this extra can cost per unit for the whole rental (child seat capped at 5 days, say). */
  capPerUnit?: number | null;
  taxable?: boolean;
};

export type Protection = { code: string; label: string; perDay: number; taxable?: boolean };

export type Fee = { code: string; label: string; amount: number; taxable?: boolean };

export type QuoteInput = {
  plan: RatePlan;
  pickupAt: Date | string;
  returnAt: Date | string;
  terms?: Partial<PricingTerms>;
  extras?: Extra[];
  protection?: Protection | null;
  /** Fees from rules (young driver, airport) and logistics (delivery, collection, one-way). Taxable unless said. */
  fees?: Fee[];
  /** Discount on rental + protection, basis points. */
  discountBp?: number;
  /** Security deposit (not part of the price, not taxed). */
  deposit?: number;
};

export type QuoteLine = {
  kind: 'rental' | 'late' | 'protection' | 'extra' | 'fee' | 'discount';
  code: string;
  label: string;
  quantity: number;
  unit: Money | null;
  amount: Money;
  taxable: boolean;
};

export type Length = {
  minutes: number;
  /** Rental days charged for the car (after grace and late-hour rules). */
  days: number;
  /** Started hours of lateness charged hourly (0 when none or when a full day was charged). */
  lateHours: number;
  /** Started 24 h periods, for extras and protection (no grace). */
  extraDays: number;
};

export type Quote = {
  currency: string;
  length: Length;
  blocks: { months: number; weeks: number; days: number };
  includedKm: number | null;
  lines: QuoteLine[];
  /** Before discount, before tax-exclusive VAT. */
  subtotal: Money;
  discount: Money;
  taxable: Money;
  tax: Money;
  /** What the customer pays (VAT included either way). */
  total: Money;
  deposit: Money;
  taxInclusive: boolean;
};

const MIN = 60_000;

export class PricingError extends Error {}

/** How long the rental is, in charged days and hours. */
export function rentalLength(pickupAt: Date | string, returnAt: Date | string, terms: Pick<PricingTerms, 'graceMinutes' | 'lateHoursMax'>, minDays = 1): Length {
  const a = new Date(pickupAt).getTime();
  const b = new Date(returnAt).getTime();
  if (!Number.isFinite(a) || !Number.isFinite(b)) throw new PricingError('Pickup and return must be valid times');
  if (b <= a) throw new PricingError('Return must be after pickup');
  const minutes = Math.round((b - a) / MIN);
  const whole = Math.floor(minutes / 1440);
  const rest = minutes - whole * 1440;
  let days = whole;
  let lateHours = 0;
  if (whole === 0) days = 1;
  else if (rest > terms.graceMinutes) {
    if (rest <= terms.lateHoursMax * 60) lateHours = Math.ceil(rest / 60);
    else days += 1;
  }
  days = Math.max(days, minDays);
  const extraDays = Math.max(1, Math.ceil(minutes / 1440), minDays);
  return { minutes, days, lateHours, extraDays };
}

/** Cheapest mix of monthly, weekly and daily blocks for `days` (dynamic programming over days). */
export function bestBlocks(plan: RatePlan, days: number): { cost: number; months: number; weeks: number; days: number } {
  if (!Number.isInteger(days) || days < 1) throw new PricingError('Days must be a whole number from 1');
  if (days > 1100) throw new PricingError('Rentals over three years are priced as subscriptions');
  const weeklyOk = plan.weekly != null && days >= (plan.weeklyFromDays ?? 5);
  const monthlyOk = plan.monthly != null && days >= (plan.monthlyFromDays ?? 28);
  const cost = new Array<number>(days + 1).fill(Infinity);
  const pick = new Array<'d' | 'w' | 'm'>(days + 1);
  cost[0] = 0;
  for (let d = 1; d <= days; d++) {
    const options: [number, 'd' | 'w' | 'm'][] = [[cost[d - 1]! + plan.daily, 'd']];
    if (weeklyOk) options.push([cost[Math.max(0, d - 7)]! + plan.weekly!, 'w']);
    if (monthlyOk) options.push([cost[Math.max(0, d - 30)]! + plan.monthly!, 'm']);
    // Prefer the bigger block on a tie (fewer lines, same price).
    options.sort((x, y) => x[0] - y[0] || 'mwd'.indexOf(x[1]) - 'mwd'.indexOf(y[1]));
    cost[d] = options[0]![0];
    pick[d] = options[0]![1];
  }
  let months = 0;
  let weeks = 0;
  let single = 0;
  for (let d = days; d > 0; ) {
    const p = pick[d]!;
    if (p === 'm') {
      months++;
      d = Math.max(0, d - 30);
    } else if (p === 'w') {
      weeks++;
      d = Math.max(0, d - 7);
    } else {
      single++;
      d--;
    }
  }
  return { cost: cost[days]!, months, weeks, days: single };
}

function blocksLabel(b: { months: number; weeks: number; days: number }): string {
  const part = (n: number, one: string, many: string) => (n ? `${n} ${n === 1 ? one : many}` : '');
  return [part(b.months, 'month', 'months'), part(b.weeks, 'week', 'weeks'), part(b.days, 'day', 'days')].filter(Boolean).join(' + ');
}

/** Distance included for these blocks (null = unlimited). */
export function includedDistance(plan: RatePlan, blocks: { months: number; weeks: number; days: number }, chargedDays: number): number | null {
  if (plan.kmPerDay == null && plan.kmPerMonth == null) return null;
  const perDay = plan.kmPerDay ?? Math.floor((plan.kmPerMonth ?? 0) / 30);
  if (blocks.months === 0) return perDay * chargedDays;
  const perMonth = plan.kmPerMonth ?? perDay * 30;
  const restDays = Math.max(0, chargedDays - blocks.months * 30);
  return blocks.months * perMonth + restDays * perDay;
}

/** Excess distance charge at return. */
export function mileageCharge(plan: RatePlan, includedKm: number | null, drivenKm: number): { excessKm: number; amount: Money } {
  if (!Number.isFinite(drivenKm) || drivenKm < 0) throw new PricingError('Distance driven must be 0 or more');
  if (includedKm === null) return { excessKm: 0, amount: zero(plan.currency) };
  const excessKm = Math.max(0, Math.ceil(drivenKm - includedKm));
  return { excessKm, amount: money((plan.excessPerKm ?? 0) * excessKm, plan.currency) };
}

/** Price a rental. Throws PricingError for impossible input. */
export function quoteRental(input: QuoteInput): Quote {
  const { plan } = input;
  exponentOf(plan.currency); // validates the code
  for (const [k, v] of Object.entries({ daily: plan.daily, weekly: plan.weekly, monthly: plan.monthly, hourly: plan.hourly })) {
    if (v != null && (!Number.isSafeInteger(v) || v < 0)) throw new PricingError(`Rate ${k} must be whole minor units`);
  }
  const terms: PricingTerms = { ...DEFAULT_TERMS, ...input.terms };
  const cur = plan.currency;
  const m = (n: number) => money(n, cur);
  const length = rentalLength(input.pickupAt, input.returnAt, terms, plan.minDays ?? 1);
  const blocks = bestBlocks(plan, length.days);
  const lines: QuoteLine[] = [];

  lines.push({ kind: 'rental', code: plan.code, label: `Rental · ${blocksLabel(blocks)}`, quantity: length.days, unit: m(plan.daily), amount: m(blocks.cost), taxable: true });
  if (length.lateHours) {
    const hourly = plan.hourly ?? multiplyRatio(m(plan.daily), 1, 4).amount;
    lines.push({ kind: 'late', code: 'LATE_HOURS', label: `Late return · ${length.lateHours} h`, quantity: length.lateHours, unit: m(hourly), amount: m(hourly * length.lateHours), taxable: true });
  }
  if (input.protection) {
    const p = input.protection;
    lines.push({ kind: 'protection', code: p.code, label: p.label, quantity: length.extraDays, unit: m(p.perDay), amount: multiply(m(p.perDay), length.extraDays), taxable: p.taxable ?? true });
  }
  for (const e of input.extras ?? []) {
    const qty = e.quantity ?? 1;
    if (!Number.isInteger(qty) || qty < 1) throw new PricingError(`Quantity for ${e.code} must be a whole number from 1`);
    let perUnit = e.per === 'day' ? e.price * length.extraDays : e.price;
    if (e.capPerUnit != null) perUnit = Math.min(perUnit, e.capPerUnit);
    lines.push({
      kind: 'extra',
      code: e.code,
      label: e.per === 'day' ? `${e.label} · ${length.extraDays} day${length.extraDays === 1 ? '' : 's'}${qty > 1 ? ` × ${qty}` : ''}` : `${e.label}${qty > 1 ? ` × ${qty}` : ''}`,
      quantity: qty,
      unit: m(e.price),
      amount: m(perUnit * qty),
      taxable: e.taxable ?? true,
    });
  }
  for (const f of input.fees ?? []) lines.push({ kind: 'fee', code: f.code, label: f.label, quantity: 1, unit: null, amount: m(f.amount), taxable: f.taxable ?? true });

  const discountBase = sum(lines.filter((l) => l.kind === 'rental' || l.kind === 'protection').map((l) => l.amount), cur);
  const discount = input.discountBp ? percentBp(discountBase, input.discountBp, 'half-up') : zero(cur);
  if (discount.amount) lines.push({ kind: 'discount', code: 'DISCOUNT', label: `Discount ${percentLabel(input.discountBp!)}`, quantity: 1, unit: null, amount: m(-discount.amount), taxable: true });

  const subtotal = sum(lines.filter((l) => l.kind !== 'discount').map((l) => l.amount), cur);
  const taxable = sum(lines.filter((l) => l.taxable).map((l) => l.amount), cur);
  const nonTaxable = sum(lines.filter((l) => !l.taxable).map((l) => l.amount), cur);
  const tax = terms.taxRateBp ? taxOf(taxable, terms.taxRateBp, { inclusive: terms.taxInclusive }) : zero(cur);
  const total = terms.taxInclusive ? add(taxable, nonTaxable) : add(taxable, nonTaxable, tax);
  return {
    currency: cur,
    length,
    blocks: { months: blocks.months, weeks: blocks.weeks, days: blocks.days },
    includedKm: includedDistance(plan, blocks, length.days),
    lines,
    subtotal,
    discount,
    taxable,
    tax,
    total,
    deposit: m(input.deposit ?? 0),
    taxInclusive: terms.taxInclusive,
  };
}
