import { describe, expect, it } from 'vitest';
import { taxWords } from './tax-words';

describe('taxWords', () => {
  it('never shows VAT, TRN or Arabic to a US business', () => {
    expect(taxWords('US')).toEqual({ tax: 'Sales tax', taxId: 'Tax ID', arabic: false });
  });
  it('keeps the Gulf tax document bilingual', () => {
    expect(taxWords('AE')).toEqual({ tax: 'VAT', taxId: 'TRN', arabic: true });
    expect(taxWords('qa').arabic).toBe(true);
    expect(taxWords('OM').arabic).toBe(true);
  });
  it('uses plain words when the country is unknown', () => {
    expect(taxWords(null)).toEqual({ tax: 'Tax', taxId: 'Tax ID', arabic: false });
  });
});
