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
