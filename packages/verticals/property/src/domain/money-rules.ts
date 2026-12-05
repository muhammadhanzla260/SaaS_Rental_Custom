/** Pure money rules of property management. Amounts are minor units. */
import { allocate, money, type CurrencyCode } from '@rental/kernel';

export type Share = { ownerPartyId: string; shareBp: number };

/** Split by ownership share; the parts always add up exactly. */
export function splitByShares(amount: number, currency: CurrencyCode, shares: readonly Share[]) {
  const parts = allocate(money(amount, currency), shares.map((s) => s.shareBp));
  return shares.map((s, i) => ({ ownerPartyId: s.ownerPartyId, amount: parts[i]!.amount }));
}

/** The percentage management fee on rent actually applied, in basis points, rounded half up. */
export function managementFee(rent: number, managementBp: number): number {
  return Number((BigInt(rent) * BigInt(managementBp) + 5_000n) / 10_000n);
}

/** The placement fee for a new lease: a share of one month's rent, or a flat amount. 0 means none. */
export function placementFee(rentMinor: number, mode: string, bp: number, flatMinor: number): number {
  return mode === 'flat' ? flatMinor : managementFee(rentMinor, bp);
}

/** Rent for the days from `startDay` to the end of a month of `daysInMonth` days, rounded half up. */
export function proratedRent(rentMinor: number, startDay: number, daysInMonth: number): number {
  const days = daysInMonth - startDay + 1;
  return Number((BigInt(rentMinor) * BigInt(days) * 2n + BigInt(daysInMonth)) / (2n * BigInt(daysInMonth)));
}

export const FEE_MODES = ['percent', 'flat', 'flat_plus_percent', 'greater_of'] as const;
export type FeeMode = (typeof FEE_MODES)[number];
export type FeeTerms = { mode: FeeMode; bp: number; flatMinor: number };

/** The management fee on one whole rent charge: never more than the rent itself. */
export function chargeFee(rentMinor: number, t: FeeTerms): number {
  const pct = managementFee(rentMinor, t.bp);
  const fee = t.mode === 'percent' ? pct : t.mode === 'flat' ? t.flatMinor : t.mode === 'flat_plus_percent' ? t.flatMinor + pct : Math.max(t.flatMinor, pct);
  return Math.min(fee, rentMinor);
}

/**
 * The fee to take from one payment towards a rent charge. Percent works on the payment itself; the
 * other modes take the charge's fee in proportion to how much of the rent is now paid, so partial
 * payments add up to exactly the full fee.
 */
export function feeSlice(totalMinor: number, paidBeforeMinor: number, payingMinor: number, t: FeeTerms): number {
  if (t.mode === 'percent') return managementFee(payingMinor, t.bp);
  const full = BigInt(chargeFee(totalMinor, t));
  const total = BigInt(totalMinor);
  const upTo = (x: number) => (total === 0n ? 0n : (full * BigInt(Math.min(x, totalMinor)) + total / 2n) / total);
  return Number(upTo(paidBeforeMinor + payingMinor) - upTo(paidBeforeMinor));
}
