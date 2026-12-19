/** A bank statement as "date,amount,description" lines. Money in is positive, money out negative. */
import { parseMajor } from '@rental/kernel';

export type BankLine = { postedOn: string; amount: number; description: string };

/**
 * An OFX/QFX download (the "Quicken" or "Money" export most banks offer) as the same CSV: each
 * STMTTRN's posted date, amount and payee or memo. Works with SGML (OFX 1.x) and XML (OFX 2.x).
 */
/** "1800" / "1800.5" / "-12.30" as text with two decimals, without going through a float (QA JG-G-16). */
const twoDp = (s: string) => {
  const neg = s.startsWith('-');
  const [w, f = ''] = s.replace(/^[-+]/, '').split('.');
  return `${neg ? '-' : ''}${String(BigInt(w || '0'))}.${(f + '00').slice(0, 2)}`;
};
const realDate = (y: string, m: string, d: string) => {
  const t = new Date(Date.UTC(+y, +m - 1, +d));
  return t.getUTCFullYear() === +y && t.getUTCMonth() === +m - 1 && t.getUTCDate() === +d;
};

export function ofxToCsv(text: string): string {
  const tag = (block: string, name: string) => new RegExp(`<${name}>([^<\\r\\n]*)`, 'i').exec(block)?.[1]?.trim() ?? '';
  const blocks = text.split(/<STMTTRN>/i).slice(1).map((b) => b.split(/<\/STMTTRN>/i)[0]!);
  if (!blocks.length) throw new Error('No transactions found in this OFX file.');
  return blocks.map((b, i) => {
    const d = tag(b, 'DTPOSTED');
    const amt = tag(b, 'TRNAMT').replace(/^\+/, '');
    if (!/^\d{8}/.test(d) || !realDate(d.slice(0, 4), d.slice(4, 6), d.slice(6, 8)) || !/^-?\d{1,12}(\.\d{1,2})?$/.test(amt)) throw new Error(`Transaction ${i + 1} in the OFX file has no date or amount.`);
    const desc = [tag(b, 'NAME'), tag(b, 'MEMO')].filter(Boolean).join(' ').replace(/,/g, ' ').replace(/&amp;/g, '&').slice(0, 200);
    return `${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6, 8)},${twoDp(amt)},${desc}`;
  }).join('\n');
}

/** The statement's closing balance from an OFX file (LEDGERBAL), if it has one. */
export function ofxClosingBalance(text: string): string | null {
  const m = /<LEDGERBAL>[\s\S]*?<BALAMT>\s*([-+]?\d+(?:\.\d{1,2})?)/i.exec(text);
  return m ? twoDp(m[1]!) : null;
}

export function parseBankCsv(text: string): BankLine[] {
  if (/<OFX>/i.test(text) || /<STMTTRN>/i.test(text)) text = ofxToCsv(text);
  const out: BankLine[] = [];
  text.split(/\r?\n/).forEach((raw, i) => {
    const line = raw.trim();
    if (!line || (i === 0 && /^date\s*,/i.test(line))) return;
    const m = /^(\d{4}-\d{2}-\d{2})\s*,\s*(-?\d{1,9}(?:\.\d{1,2})?)\s*(?:,(.*))?$/.exec(line);
    if (!m) throw new Error(`Line ${i + 1} is not "2026-11-30,-1156.00,description" (no commas or $ in the amount).`);
    const amount = parseMajor(m[2]!, 'USD').amount;
    const [y, mo, d] = m[1]!.split('-');
    if (amount === 0 || !realDate(y!, mo!, d!)) throw new Error(`Line ${i + 1}: check the date and amount.`);
    out.push({ postedOn: m[1]!, amount, description: (m[3] ?? '').trim().slice(0, 200) });
  });
  return out;
}
