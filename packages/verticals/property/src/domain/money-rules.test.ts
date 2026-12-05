import { describe, expect, it } from 'vitest';
import { managementFee, splitByShares } from './money-rules';

describe('money rules', () => {
  it('charges 8% of $1,800 as $144, rounding half up', () => {
    expect(managementFee(180_000, 800)).toBe(14_400);
    expect(managementFee(25, 200)).toBe(1);
  });
  it('splits to the cent without losing one', () => {
    const parts = splitByShares(10_001, 'USD', [{ ownerPartyId: 'a', shareBp: 5000 }, { ownerPartyId: 'b', shareBp: 5000 }]);
    expect(parts.map((p) => p.amount)).toEqual([5_001, 5_000]);
  });
});
