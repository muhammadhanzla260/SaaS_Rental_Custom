/** A bank statement as "date,amount,description" lines. Money in is positive, money out negative. */
import { parseMajor } from '@rental/kernel';

export type BankLine = { postedOn: string; amount: number; description: string };

export function parseBankCsv(text: string): BankLine[] {
  const out: BankLine[] = [];
  text.split(/\r?\n/).forEach((raw, i) => {
    const line = raw.trim();
    if (!line || (i === 0 && /^date\s*,/i.test(line))) return;
    const m = /^(\d{4}-\d{2}-\d{2})\s*,\s*(-?\d{1,9}(?:\.\d{1,2})?)\s*(?:,(.*))?$/.exec(line);
    if (!m) throw new Error(`Line ${i + 1} is not "2026-11-30,-1156.00,description" (no commas or $ in the amount).`);
    const amount = parseMajor(m[2]!, 'USD').amount;
    if (amount === 0 || Number.isNaN(Date.parse(m[1]!))) throw new Error(`Line ${i + 1}: check the date and amount.`);
    out.push({ postedOn: m[1]!, amount, description: (m[3] ?? '').trim().slice(0, 200) });
  });
  return out;
}
