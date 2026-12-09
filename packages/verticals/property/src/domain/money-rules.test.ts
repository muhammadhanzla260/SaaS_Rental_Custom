import { describe, expect, it } from 'vitest';
import { managementFee, placementFee, proratedRent, splitByShares } from './money-rules';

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

describe('placement fee and proration', () => {
  it('takes half a month or a flat amount', () => {
    expect(placementFee(180_000, 'percent', 5_000, 0)).toBe(90_000);
    expect(placementFee(180_000, 'flat', 5_000, 25_000)).toBe(25_000);
    expect(placementFee(180_000, 'percent', 0, 25_000)).toBe(0);
  });
  it('prorates the first month by days left', () => {
    expect(proratedRent(300_000, 1, 30)).toBe(300_000);
    expect(proratedRent(300_000, 16, 30)).toBe(150_000);
    expect(proratedRent(100_000, 31, 31)).toBe(3_226);
  });
});
