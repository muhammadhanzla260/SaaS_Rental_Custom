/** What a reservation keeps of its price (shared by reservations and billing). */
import type { priceInTx } from './fleet';

/** What a reservation keeps of its price: the quote, the VAT terms it was priced under, and the choices to re-price it with. */
export type StoredInputs = { extras: { code: string; quantity: number }[]; protection: string | null; discountBp: number };
export type StoredQuote = {
  lines: Awaited<ReturnType<typeof priceInTx>>['quote']['lines'];
  total: { amount: number; currency: string }; tax: { amount: number; currency: string }; deposit: { amount: number; currency: string };
  days: number; taxRateBp?: number; taxInclusive?: boolean; inputs?: StoredInputs;
};
export function storedQuote(priced: Awaited<ReturnType<typeof priceInTx>>, inputs: StoredInputs): StoredQuote {
  return {
    lines: priced.quote.lines, total: priced.quote.total, tax: priced.quote.tax, deposit: priced.quote.deposit, days: priced.quote.length.days,
    taxRateBp: Number(priced.settings['cars.vat_bp'] ?? 0), taxInclusive: !!priced.settings['cars.prices_include_vat'], inputs,
  };
}
export function inputsOf(r: { quote: unknown }): StoredInputs {
  const i = (r.quote as StoredQuote | null)?.inputs;
  return { extras: (i?.extras ?? []).map((x) => ({ code: x.code, quantity: x.quantity ?? 1 })), protection: i?.protection ?? null, discountBp: i?.discountBp ?? 0 };
}

