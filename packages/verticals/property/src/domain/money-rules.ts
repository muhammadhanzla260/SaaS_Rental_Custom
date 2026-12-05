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
