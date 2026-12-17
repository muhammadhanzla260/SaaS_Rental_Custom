/** What a country calls its sales tax, for labels on screens and printed documents. */
export type TaxWords = { tax: string; taxId: string; arabic: boolean };

/** Countries whose tax documents are printed in English and Arabic side by side. */
const ARABIC = new Set(['AE', 'QA', 'OM']);
const TAX: Record<string, string> = { AE: 'VAT', QA: 'VAT', OM: 'VAT', GB: 'VAT', IE: 'VAT', CA: 'GST/HST', US: 'Sales tax' };
const TAX_ID: Record<string, string> = { AE: 'TRN', QA: 'Tax card number', OM: 'VAT number', GB: 'VAT number', IE: 'VAT number', CA: 'GST/HST number', US: 'Tax ID' };

export function taxWords(country: string | null | undefined): TaxWords {
  const c = (country ?? '').toUpperCase();
  return { tax: TAX[c] ?? 'Tax', taxId: TAX_ID[c] ?? 'Tax ID', arabic: ARABIC.has(c) };
}
