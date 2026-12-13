import { describe, expect, it } from 'vitest';
import { estimate, PLANS } from './plans';

describe('plans (build spec v7 §5)', () => {
  // The spec's table is the source of truth. Note: it is not an exact 20% (35 × 0.8 = 28), see the hand-off note.
  it('matches the published price table', () => {
    expect(PLANS.map((p) => [p.name, p.y, p.m])).toEqual([['Start', 29, 35], ['Grow', 69, 87], ['Scale', 149, 187], ['Custom', 349, 349]]);
  });
  it('six users with Deliveries on yearly = $78', () => {
    expect(estimate({ users: 6, locations: 1, cycle: 'y', del: true }).total).toBe(78);
  });
  it('three locations on monthly with Deliveries = $270', () => {
    const e = estimate({ users: 1, locations: 3, cycle: 'm', del: true });
    expect(e.plan.name).toBe('Scale');
    expect(e.total).toBe(270);
  });
  it('extra locations only charge on Scale, at $29 yearly', () => {
    expect(estimate({ users: 2, locations: 2, cycle: 'y' }).locations).toBe(29);
    expect(estimate({ users: 20, locations: 3, cycle: 'y' }).locations).toBe(0);
    expect(estimate({ users: 3, locations: 1, cycle: 'y' }).locations).toBe(0);
  });
});
