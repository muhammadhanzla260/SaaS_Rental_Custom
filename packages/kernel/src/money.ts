/**
 * Money in any currency. Amounts are integers in the currency's minor unit; the number of decimals comes
 * from ISO 4217 (USD, AED, QAR: 2; OMR, KWD, BHD: 3; JPY: 0). All rounding happens here, nowhere else.
 *
 * Amounts are JavaScript numbers that must stay safe integers (|x| < 2^53, i.e. about 90 trillion dollars).
 * Multiplication and division go through BigInt so a percentage or a rate never loses precision.
 */

/** ISO 4217 minor-unit exponents that are not 2. Every other code has 2 decimals. */
const EXPONENT_OVERRIDES: Readonly<Record<string, 0 | 3 | 4>> = {
  // 0 decimals
  BIF: 0, CLP: 0, DJF: 0, GNF: 0, ISK: 0, JPY: 0, KMF: 0, KRW: 0, PYG: 0, RWF: 0, UGX: 0, UYI: 0, VND: 0,
  VUV: 0, XAF: 0, XOF: 0, XPF: 0,
  // 3 decimals
  BHD: 3, IQD: 3, JOD: 3, KWD: 3, LYD: 3, OMR: 3, TND: 3,
  // 4 decimals
  CLF: 4, UYW: 4,
};

const CODE_RE = /^[A-Z]{3}$/;

export type CurrencyCode = string;

export type Money = { readonly amount: number; readonly currency: CurrencyCode };

export type RoundingMode = 'half-up' | 'half-even' | 'down' | 'up';

export class MoneyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'MoneyError';
  }
}

export function isCurrencyCode(code: string): boolean {
  return CODE_RE.test(code);
}

function assertCode(code: string): void {
  if (!CODE_RE.test(code)) throw new MoneyError(`Not an ISO 4217 currency code: ${JSON.stringify(code)}`);
}

/** Decimal places of the currency's minor unit (OMR → 3, USD → 2, JPY → 0). */
export function exponentOf(currency: CurrencyCode): number {
  assertCode(currency);
  return EXPONENT_OVERRIDES[currency] ?? 2;
}

/** How many minor units make one major unit (OMR → 1000). */
export function minorPerMajor(currency: CurrencyCode): number {
  return 10 ** exponentOf(currency);
}

function assertAmount(amount: number): void {
  if (!Number.isSafeInteger(amount)) throw new MoneyError(`Money amounts are whole minor units; got ${amount}`);
}

export function money(amount: number, currency: CurrencyCode): Money {
  assertCode(currency);
  assertAmount(amount);
  return Object.freeze({ amount: amount === 0 ? 0 : amount, currency });
}

export function zero(currency: CurrencyCode): Money {
  return money(0, currency);
}

function sameCurrency(a: Money, b: Money): void {
  if (a.currency !== b.currency) throw new MoneyError(`Currency mismatch: ${a.currency} vs ${b.currency}`);
}

export function add(a: Money, ...rest: Money[]): Money {
  let total = a.amount;
  for (const m of rest) {
    sameCurrency(a, m);
    total += m.amount;
  }
  return money(total, a.currency);
}

export function subtract(a: Money, b: Money): Money {
  sameCurrency(a, b);
  return money(a.amount - b.amount, a.currency);
}

export function negate(a: Money): Money {
  return money(-a.amount, a.currency);
}

export function sum(items: readonly Money[], currency: CurrencyCode): Money {
  return items.reduce((acc, m) => add(acc, m), zero(currency));
}

export function compare(a: Money, b: Money): -1 | 0 | 1 {
  sameCurrency(a, b);
  return a.amount < b.amount ? -1 : a.amount > b.amount ? 1 : 0;
}

export function isZero(a: Money): boolean {
  return a.amount === 0;
}

export function isNegative(a: Money): boolean {
  return a.amount < 0;
}

export function min(a: Money, b: Money): Money {
  return compare(a, b) <= 0 ? a : b;
}

export function max(a: Money, b: Money): Money {
  return compare(a, b) >= 0 ? a : b;
}

/** Integer division of n / d (BigInt) with the given rounding. d must be positive. */
export function divRound(n: bigint, d: bigint, mode: RoundingMode = 'half-up'): bigint {
  if (d <= 0n) throw new MoneyError('Divisor must be positive');
  const neg = n < 0n;
  const abs = neg ? -n : n;
  let q = abs / d;
  const r = abs % d;
  if (r !== 0n) {
    const twice = r * 2n;
    let bump = false;
    switch (mode) {
      case 'down':
        bump = false;
        break;
      case 'up':
        bump = true;
        break;
      case 'half-up':
        bump = twice >= d;
        break;
      case 'half-even':
        bump = twice > d || (twice === d && q % 2n === 1n);
        break;
    }
    if (bump) q += 1n;
  }
  return neg ? -q : q;
}

function toSafe(n: bigint): number {
  const v = Number(n);
  if (!Number.isSafeInteger(v)) throw new MoneyError('Money amount overflow');
  return v;
}

/** a × numerator / denominator, rounded once. multiplyRatio(AED 100.00, 5, 100) = AED 5.00. */
export function multiplyRatio(a: Money, numerator: number | bigint, denominator: number | bigint, mode: RoundingMode = 'half-up'): Money {
  const n = BigInt(numerator);
  const d = BigInt(denominator);
  if (d === 0n) throw new MoneyError('Division by zero');
  const sign = d < 0n ? -1n : 1n;
  return money(toSafe(divRound(BigInt(a.amount) * n * sign, d * sign, mode)), a.currency);
}

/** Basis points: 500 bp = 5%. percentBp(OMR 10.000, 500) = OMR 0.500. */
export function percentBp(a: Money, basisPoints: number, mode: RoundingMode = 'half-up'): Money {
  if (!Number.isInteger(basisPoints)) throw new MoneyError('Basis points must be whole');
  return multiplyRatio(a, basisPoints, 10_000, mode);
}

/** Quantity × unit price, where quantity may be fractional (e.g. 2.5 hours). Rounded once. */
export function multiply(a: Money, quantity: number, mode: RoundingMode = 'half-up'): Money {
  if (Number.isInteger(quantity)) return money(a.amount * quantity, a.currency);
  const [num, den] = decimalToFraction(quantity);
  return multiplyRatio(a, num, den, mode);
}

function decimalToFraction(x: number): [bigint, bigint] {
  if (!Number.isFinite(x)) throw new MoneyError('Quantity must be finite');
  const s = x.toString();
  if (s.includes('e')) throw new MoneyError(`Quantity too small or large: ${s}`);
  const [int, frac = ''] = s.split('.');
  const den = 10n ** BigInt(frac.length);
  return [BigInt(`${int}${frac}`.replace('+', '')), den];
}

/**
 * Split an amount across weights without losing a minor unit. The remainder goes to the largest
 * fractional parts first (ties: earliest index). allocate(AED 100.00, [1,1,1]) = 33.34, 33.33, 33.33.
 */
export function allocate(a: Money, weights: readonly number[]): Money[] {
  if (weights.length === 0) throw new MoneyError('No weights');
  if (weights.some((w) => !Number.isInteger(w) || w < 0)) throw new MoneyError('Weights must be whole and not negative');
  const total = weights.reduce((s, w) => s + w, 0);
  if (total === 0) throw new MoneyError('Weights sum to zero');
  const amt = BigInt(a.amount);
  const neg = amt < 0n;
  const abs = neg ? -amt : amt;
  const T = BigInt(total);
  const parts = weights.map((w) => (abs * BigInt(w)) / T);
  const rems = weights.map((w, i) => ({ i, r: (abs * BigInt(w)) % T }));
  let left = abs - parts.reduce((s, p) => s + p, 0n);
  rems.sort((x, y) => (y.r > x.r ? 1 : y.r < x.r ? -1 : x.i - y.i));
  for (const { i } of rems) {
    if (left === 0n) break;
    parts[i] = (parts[i] ?? 0n) + 1n;
    left -= 1n;
  }
  return parts.map((p) => money(toSafe(neg ? -p : p), a.currency));
}

/**
 * Parse a decimal string in major units ("12.5", "-0.075") exactly. Refuses more decimals than the
 * currency has unless a rounding mode is given.
 */
export function parseMajor(text: string, currency: CurrencyCode, mode?: RoundingMode): Money {
  const exp = exponentOf(currency);
  const t = text.trim().replace(/,/g, '');
  const m = /^([+-])?(\d+)(?:\.(\d+))?$/.exec(t);
  if (!m) throw new MoneyError(`Not an amount: ${JSON.stringify(text)}`);
  const [, sign, int = '0', frac = ''] = m;
  let minor: bigint;
  if (frac.length <= exp) {
    minor = BigInt(int + frac.padEnd(exp, '0'));
  } else {
    if (!mode) throw new MoneyError(`${currency} has ${exp} decimals; got ${frac.length}`);
    const n = BigInt(int + frac);
    minor = divRound(n, 10n ** BigInt(frac.length - exp), mode);
  }
  return money(toSafe(sign === '-' ? -minor : minor), currency);
}

/** Exact major-unit string with the currency's decimals: OMR 1500 → "1.500". */
export function toMajorString(a: Money): string {
  const exp = exponentOf(a.currency);
  const neg = a.amount < 0;
  const abs = Math.abs(a.amount).toString().padStart(exp + 1, '0');
  const int = exp ? abs.slice(0, -exp) : abs;
  const frac = exp ? abs.slice(-exp) : '';
  return `${neg ? '-' : ''}${int}${frac ? `.${frac}` : ''}`;
}

/** Localised display ("AED 3,000.00", "ر.ع.‏ 1.500"). Always shows the currency's full decimals. */
export function format(a: Money, locale = 'en-US', options: { display?: 'symbol' | 'code' | 'narrowSymbol' } = {}): string {
  const exp = exponentOf(a.currency);
  const f = new Intl.NumberFormat(locale, {
    style: 'currency',
    currency: a.currency,
    currencyDisplay: options.display ?? 'symbol',
    minimumFractionDigits: exp,
    maximumFractionDigits: exp,
  });
  // Intl takes a decimal string exactly (no float rounding) since ES2023.
  return f.format(toMajorString(a) as unknown as number);
}

/** Convert legacy 2-decimal "cents" values (event tenants, USD) into Money. */
export function fromCents(cents: number, currency: CurrencyCode): Money {
  const exp = exponentOf(currency);
  if (exp === 2) return money(cents, currency);
  if (exp > 2) return money(cents * 10 ** (exp - 2), currency);
  return money(toSafe(divRound(BigInt(cents), BigInt(10 ** (2 - exp)))), currency);
}

/** Tax on a net amount, or the tax inside a tax-inclusive gross amount (UAE prices are shown inclusive). */
export function taxOf(amount: Money, rateBp: number, opts: { inclusive?: boolean; mode?: RoundingMode } = {}): Money {
  const mode = opts.mode ?? 'half-up';
  if (!opts.inclusive) return percentBp(amount, rateBp, mode);
  return multiplyRatio(amount, rateBp, 10_000 + rateBp, mode);
}

/** "10%" or "2.5%" from basis points (display only). */
export function percentLabel(basisPoints: number): string {
  return `${Number((basisPoints / 100).toFixed(2))}%`;
}
