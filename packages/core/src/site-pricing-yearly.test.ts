import { describe, expect, it } from 'vitest';
import { DEFAULT_SITE_PRICING as D, yearlyDearer, yearlySaves } from './site-pricing';

describe('yearly price claims', () => {
  it('holds for the built-in prices', () => {
    expect(yearlySaves(D)).toBe(true);
    for (const list of [D.plans, D.addons, D.property.plans, D.cars.plans]) expect(yearlyDearer(list)).toEqual([]);
  });

  it('names the plans whose yearly price is higher, and drops the claim (QA AL-04)', () => {
    const plans = D.plans.map((p) => (p.id === 'start' ? { ...p, y: { pay: 50, was: null } } : p));
    expect(yearlyDearer(plans)).toEqual(['Start']);
    expect(yearlySaves({ ...D, plans })).toBe(false);
  });
});
