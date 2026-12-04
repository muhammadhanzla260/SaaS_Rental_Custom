import { describe, expect, it } from 'vitest';
import { periodProblem } from './period';

const now = new Date('2026-11-19T10:00:00Z');
const at = (h: number) => new Date(now.getTime() + h * 3_600_000);

describe('booking dates a person can mean (QA AM-01, AM-02, AM-16)', () => {
  it('accepts a normal rental and a walk-in a few minutes late', () => {
    expect(periodProblem(at(2), at(74), { now })).toBeNull();
    expect(periodProblem(at(-0.1), at(24), { now })).toBeNull();
  });
  it('refuses the past, a return before or at pick-up, under an hour, over a year, over 2 years ahead', () => {
    expect(periodProblem(new Date('2020-01-01'), new Date('2020-01-04'), { now })?.message).toMatch(/in the past/);
    expect(periodProblem(at(48), at(24), { now })?.field).toBe('returnAt');
    expect(periodProblem(at(24), at(24), { now })?.message).toMatch(/after the pick-up/);
    expect(periodProblem(at(24), at(24.5), { now })?.message).toMatch(/at least 1 hour/);
    expect(periodProblem(at(24), at(24 + 400 * 24), { now })?.message).toMatch(/at most 1 year/);
    expect(periodProblem(new Date('3000-01-01'), new Date('3000-01-03'), { now })?.message).toMatch(/2 years ahead/);
    expect(periodProblem(new Date('nope'), at(5), { now })?.field).toBe('pickupAt');
  });
  it('the rule test bench may price past dates', () => {
    expect(periodProblem(new Date('2020-01-01'), new Date('2020-01-04'), { now, allowPast: true })).toBeNull();
  });
});
