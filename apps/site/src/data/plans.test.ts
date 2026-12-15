import { describe, expect, it } from 'vitest';
import { normalizeSitePricing } from '@rental/core/site-pricing';
import { DEFAULT_SITE_PRICING as D, estimate, priceText } from './plans';

describe('plans (build spec v7 §5, defaults)', () => {
  it('locations take any text; {price} follows the yearly/monthly switch', () => {
    expect(priceText(D, 'plan.scale.locations.y')).toBe('1, add more for $29/mo each');
    expect(priceText(D, 'plan.scale.locations.m')).toBe('1, add more for $37/mo each');
    const c = normalizeSitePricing({ ...D, plans: D.plans.map((p) => (p.id === 'scale' ? { ...p, locations: 'Up to 5 sites' } : p)) });
    expect(priceText(c, 'plan.scale.locations.y')).toBe('Up to 5 sites');
  });
  // The spec's table is the source of truth. Note: it is not an exact 20% (35 × 0.8 = 28).
  it('matches the published price table', () => {
    expect(D.plans.map((p) => [p.name, p.y.pay, p.m.pay])).toEqual([['Start', 29, 35], ['Grow', 69, 87], ['Scale', 149, 187], ['Custom', 349, 349]]);
  });
  it('six users with Deliveries on yearly = $78', () => {
    expect(estimate(D, { users: 6, locations: 1, cycle: 'y', del: true }).total).toBe(78);
  });
  it('three locations on monthly with Deliveries = $270', () => {
    const e = estimate(D, { users: 1, locations: 3, cycle: 'm', del: true });
    expect(e.plan.name).toBe('Scale');
    expect(e.total).toBe(270);
  });
  it('extra locations only charge on Scale, at $29 yearly', () => {
    expect(estimate(D, { users: 2, locations: 2, cycle: 'y' }).locations).toBe(29);
    expect(estimate(D, { users: 20, locations: 3, cycle: 'y' }).locations).toBe(0);
    expect(estimate(D, { users: 3, locations: 1, cycle: 'y' }).locations).toBe(0);
  });
});

describe('configured prices', () => {
  const c = normalizeSitePricing({
    offerLabel: 'Launch offer',
    plans: [{ id: 'grow', y: { pay: 59, was: 69 }, m: { pay: 79, was: 50 } }],
    addons: [{ id: 'loc', y: { pay: 25, was: null } }],
  });
  it('shows the payable and the crossed-out price', () => {
    expect(priceText(c, 'plan.grow.y.pay')).toBe('$59');
    expect(priceText(c, 'plan.grow.y.was')).toBe('$69');
    expect(priceText(c, 'offer.grow.y')).toBe('Launch offer');
  });
  it('drops a crossed-out price that is not higher than the payable one', () => {
    expect(priceText(c, 'plan.grow.m.was')).toBe('');
    expect(priceText(c, 'offer.grow.m')).toBe('');
  });
  it('keeps defaults for anything not set, and uses new prices in the estimator', () => {
    expect(priceText(c, 'plan.start.y.pay')).toBe('$29');
    expect(priceText(c, 'plan.custom.y.pay')).toBe('From $349');
    expect(priceText(c, 'addon.pos.y')).toBe('$9/user/mo');
    expect(estimate(c, { users: 3, locations: 1, cycle: 'y' }).total).toBe(59);
    expect(estimate(c, { users: 1, locations: 3, cycle: 'y' }).locations).toBe(50);
  });
  it('ignores junk input', () => {
    expect(normalizeSitePricing('nope')).toEqual(D);
    expect(normalizeSitePricing({ plans: [{ id: 'grow', y: { pay: -5 } }] }).plans[1]!.y.pay).toBe(69);
  });
});

describe('property and car rental pricing', () => {
  it('an old saved config (events only) keeps the property and car defaults', () => {
    const c = normalizeSitePricing({ plans: [{ id: 'grow', y: { pay: 59, was: null } }] });
    expect(c.property.status).toBe('early');
    expect(c.cars.status).toBe('soon');
    expect(c.property.plans.map((p) => p.id)).toEqual(['essentials', 'growth', 'portfolio']);
  });
  it('reads a saved property config and ignores unknown plans and bad values', () => {
    const c = normalizeSitePricing({
      property: {
        status: 'live', headline: 'Per door',
        plans: [{ id: 'growth', unit: '/unit/mo', y: { pay: 3, was: 4 }, features: ['A', '', 'B', 7] }, { id: 'nope', name: 'X' }],
      },
      cars: { status: 'bogus' },
    });
    expect(c.property.status).toBe('live');
    expect(priceText(c, 'vp.property.headline')).toBe('Per door');
    expect(priceText(c, 'vp.property.growth.y')).toBe('$3');
    expect(priceText(c, 'vp.property.growth.y.was')).toBe('$4');
    expect(priceText(c, 'vp.property.growth.unit')).toBe('/unit/mo');
    expect(c.property.plans.find((p) => p.id === 'growth')!.features).toEqual(['A', 'B']);
    expect(priceText(c, 'vp.property.portfolio.y')).toMatch(/^From /);
    expect(c.property.plans).toHaveLength(3);
    expect(c.cars.status).toBe('soon');
  });
});
