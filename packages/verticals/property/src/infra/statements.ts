/**
 * Owner statement PDFs: the same figures the statement row holds (which the database checked when it
 * was issued), laid out for printing and for attaching to the owner's email.
 */
import { sql } from 'drizzle-orm';
import { z } from 'zod';
import type { Db, Tx } from '../db';
import { OrgError } from '@rental/platform';
import { dateText, usdText } from './notices';
import { renderPdf } from './pdf';
import { run } from './run';

type Line = { date: string; property: string; amount: number; what: string };

export async function statementPdfTx(tx: Tx, statementId: string, ownerPartyId?: string) {
  const [s] = await tx.execute<{
    period: string; beginning: string; receipts: string; fees: string; payouts: string; other: string; ending: string; lines: Line[]; issued: string;
    owner: string; line1: string | null; city: string | null; region: string | null; postal: string | null; owner_party_id: string;
    business: string; b_line1: string | null; b_city: string | null; b_region: string | null; b_postal: string | null; b_phone: string | null; b_email: string | null;
  }>(sql`
    select s.period, s.beginning_minor::text as beginning, s.receipts_minor::text as receipts, s.fees_minor::text as fees, s.payouts_minor::text as payouts,
      s.other_minor::text as other, s.ending_minor::text as ending, s.lines, s.issued_at::date::text as issued, s.owner_party_id,
      c.display_name as owner, c.line1, c.city, c.region, c.postal_code as postal,
      t.name as business, t.line1 as b_line1, t.city as b_city, t.region as b_region, t.postal_code as b_postal, t.phone as b_phone, t.email::text as b_email
    from property.owner_statements s join public.customers c on c.id = s.owner_party_id and c.tenant_id = s.tenant_id
    join public.tenants t on t.id = s.tenant_id where s.id = ${z.uuid().parse(statementId)}`);
  if (!s || (ownerPartyId && s.owner_party_id !== ownerPartyId)) throw new OrgError('Statement not found.', 'not_found');
  const label = new Date(`${s.period}-15T12:00:00Z`).toLocaleDateString('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' });
  const addr = (...p: (string | null)[]) => p.filter(Boolean).join(', ');
  const bytes = renderPdf({
    title: `Owner statement: ${label}`,
    subtitle: [
      `${s.business}${addr(s.b_line1, s.b_city, s.b_region, s.b_postal) ? ` · ${addr(s.b_line1, s.b_city, s.b_region, s.b_postal)}` : ''}`,
      [s.b_phone, s.b_email].filter(Boolean).join(' · '),
      `For ${s.owner}${addr(s.line1, s.city, s.region, s.postal) ? `, ${addr(s.line1, s.city, s.region, s.postal)}` : ''} · issued ${dateText(s.issued)}`,
    ].filter(Boolean),
    footer: `${s.business} · statement ${s.period} for ${s.owner}`,
    blocks: [
      { kind: 'heading', text: 'Summary' },
      { kind: 'pairs', pairs: [
        ['Brought forward', usdText(Number(s.beginning))], ['Rent and other money received', usdText(Number(s.receipts))],
        ['Management fees', usdText(-Number(s.fees))], ['Paid to you', usdText(-Number(s.payouts))],
        ['Repairs, other fees and adjustments', usdText(Number(s.other))], ['Your balance at month end', usdText(Number(s.ending))],
      ] },
      { kind: 'heading', text: 'Activity' },
      { kind: 'table', columns: [{ label: 'Date', width: 1.3 }, { label: 'Property', width: 3 }, { label: 'What', width: 2.6 }, { label: 'Amount', width: 1.5, align: 'right' }],
        rows: s.lines.map((l) => [l.date, l.property, l.what, usdText(l.amount)]), total: ['', '', 'Net for the month', usdText(s.lines.reduce((t, l) => t + l.amount, 0))] },
      { kind: 'text', size: 8.5, lines: ['Money is held in the trust account until it is paid to you. Amounts paid out show as negative. The month was reconciled to the trust bank statement before this statement was issued.'] },
    ],
  });
  return { bytes, filename: `statement-${s.period}-${s.owner.replace(/[^a-z0-9]+/gi, '-').toLowerCase().slice(0, 40)}.pdf` };
}

/** Staff download, or an owner's own (pass their party id). */
export const ownerStatementPdf = (db: Db, tenantId: string, statementId: string, ownerPartyId?: string) => run(db, tenantId, (tx) => statementPdfTx(tx, statementId, ownerPartyId));
