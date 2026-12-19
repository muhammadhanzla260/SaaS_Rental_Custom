import { describe, expect, it } from 'vitest';
import { activeMeter, IDLE_AFTER_MS, isUnattended } from './activity-human';

describe('activity of a person', () => {
  it('counts the time between inputs', () => {
    const m = activeMeter();
    for (const t of [1000, 4000, 9000, 20_000]) m.input(t);
    expect(m.take()).toBe(19_000);
  });

  it('a tab nobody touches has no active time', () => {
    const m = activeMeter();
    expect(m.take()).toBe(0);
    m.input(1000);
    expect(m.take()).toBe(0);
  });

  it('leaves out idle gaps', () => {
    const m = activeMeter();
    m.input(0);
    m.input(10_000);
    m.input(2 * 3_600_000);
    m.input(2 * 3_600_000 + 5000);
    expect(m.take()).toBe(15_000);
  });

  it('a gap of exactly the limit still counts, and take starts afresh', () => {
    const m = activeMeter();
    m.input(0);
    m.input(IDLE_AFTER_MS);
    expect(m.take()).toBe(IDLE_AFTER_MS);
    m.input(IDLE_AFTER_MS + 1000);
    expect(m.take()).toBe(0);
  });

  it('knows what happens by itself', () => {
    for (const n of ['Went offline', 'Back online', 'Left page', 'Switched away from page']) expect(isUnattended(n)).toBe(true);
    for (const n of ['Opened Products', 'Clicked "Save"', 'Save product', 'Active on Products', 'Browser error']) expect(isUnattended(n)).toBe(false);
  });
});
