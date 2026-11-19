import { describe, expect, it } from 'vitest';
import { clashesWithCarNumbers, documentNumberingSaveSchema, documentNumberingSchema } from './settings';

describe('event numbers never look like car numbers (QA JG-07)', () => {
  it('refuses prefixes the car side uses', () => {
    for (const p of ['R-{LOC}-', 'r-', 'R-X-', 'INV-', 'CN-', 'RCT-']) expect(clashesWithCarNumbers(p)).toBe(true);
    for (const p of ['Q-{LOC}-', 'INV-{YYYY}-', 'PAY-{LOC}-', 'RCPT-', 'EV-INV-', 'RENT-']) expect(clashesWithCarNumbers(p)).toBe(false);
  });
  it('the defaults save; a clashing prefix is refused with a clear message', () => {
    expect(documentNumberingSaveSchema.safeParse({}).success).toBe(true);
    const r = documentNumberingSaveSchema.safeParse({ quotePrefix: 'R-{LOC}-', invoicePrefix: 'INV-' });
    expect(r.success).toBe(false);
    expect(r.error!.issues.map((i) => i.path[0]).sort()).toEqual(['invoicePrefix', 'quotePrefix']);
  });
  it('settings already stored with an old prefix still load (only saving is checked)', () => {
    expect(documentNumberingSchema.safeParse({ quotePrefix: 'R-{LOC}-' }).success).toBe(true);
  });
});
