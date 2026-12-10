/**
 * Issued documents (C3): tax invoices, credit notes and receipts. Numbered from their own sequence per
 * prefix, hashed, and immutable once written (the database refuses updates and deletes). A mistake is
 * corrected with a credit note against the invoice, never by editing it.
 *
 * Tax invoices and credit notes post to the ledger in the same transaction; receipts only record a
 * payment that has already posted.
 */
import { and, asc, eq, sql } from 'drizzle-orm';
import { canonicalJson, money, sha256Hex, taxOf } from '@rental/kernel';
import type { AnyDb, TxOf } from '@rental/platform-db';
type Tx = TxOf<AnyDb>;
import { issuedDocuments, tenants, type DocumentLine, type DocumentParty, type IssuedDocumentKind, type LedgerAccount } from '@rental/platform-db/schema';
import { audit, type Actor } from '../../audit/contract';
import { OrgError } from '../../errors/contract';
import { postLedger } from '../../ledger/contract';

export type IssuedDocument = typeof issuedDocuments.$inferSelect;

/** A priced line as the booking quoted it: `amount` includes tax when prices include tax. */
export type PricedLine = { code: string; label: string; quantity: number; unit: number | null; amount: number; taxable: boolean; revenue?: LedgerAccount };

const PREFIX: Record<IssuedDocumentKind, string> = { tax_invoice: 'INV-', credit_note: 'CN-', receipt: 'RCT-' };

/**
 * Split priced lines into net, tax and gross so the document's tax equals the tax on the taxable total
 * exactly (each line rounded, the rounding difference put on the largest taxable line).
 */
export function splitLines(lines: PricedLine[], currency: string, rateBp: number, inclusive: boolean): DocumentLine[] {
  const out: DocumentLine[] = lines.map((l) => {
    const tax = l.taxable && rateBp ? taxOf(money(l.amount, currency), rateBp, { inclusive }).amount : 0;
    const net = inclusive ? l.amount - tax : l.amount;
    return { code: l.code, label: l.label, quantity: l.quantity, unit: l.unit, net, tax, gross: net + tax, taxable: l.taxable };
  });
  const taxableAmount = lines.filter((l) => l.taxable).reduce((s, l) => s + l.amount, 0);
  const want = rateBp ? taxOf(money(taxableAmount, currency), rateBp, { inclusive }).amount : 0;
  const diff = want - out.reduce((s, l) => s + l.tax, 0);
  if (diff) {
    const target = out.filter((l) => l.taxable).sort((a, b) => b.gross - a.gross)[0];
    if (target) {
      target.tax += diff;
      if (inclusive) target.net -= diff;
      else target.gross += diff;
    }
  }
  return out;
}

async function sellerOf(tx: Tx, tenantId: string): Promise<DocumentParty> {
  const [t] = await tx.select().from(tenants).where(eq(tenants.id, tenantId)).limit(1);
  if (!t) throw new OrgError('Workspace not found.', 'not_found');
  const address = [t.line1, t.line2, t.city, t.region, t.postalCode, t.addressCountry].filter(Boolean).join(', ') || null;
  return { name: t.name, legalName: t.legalName, taxId: t.taxId, address, email: t.email, phone: t.phone };
}

async function nextNumber(tx: Tx, kind: IssuedDocumentKind): Promise<string> {
  const prefix = PREFIX[kind];
  const [row] = (await tx.execute(sql`select app_next_number(${`doc:${kind}:${prefix}`}, ${prefix}, 6) as number`)) as unknown as [{ number: string }];
  return row.number;
}

export type IssueInput = {
  kind: IssuedDocumentKind;
  orderId: string;
  currency: string;
  buyer: DocumentParty;
  lines: PricedLine[];
  taxRateBp: number;
  pricesIncludeTax: boolean;
  correctsId?: string | null;
  paymentId?: string | null;
};

/** Issue a document (inside the caller's transaction). Invoices and credit notes post to the ledger. */
export async function issueDocument(tx: Tx, tenantId: string, actor: Actor, input: IssueInput): Promise<IssuedDocument> {
  if (!input.lines.length) throw new OrgError('A document needs at least one line.', 'invalid');
  const lines = splitLines(input.lines, input.currency, input.taxRateBp, input.pricesIncludeTax);
  const net = lines.reduce((s, l) => s + l.net, 0);
  const tax = lines.reduce((s, l) => s + l.tax, 0);
  const gross = net + tax;
  if (input.kind !== 'receipt' && gross <= 0) throw new OrgError('An invoice or credit note must be for more than zero.', 'invalid');
  if (input.kind === 'credit_note') {
    if (!input.correctsId) throw new OrgError('A credit note must say which invoice it corrects.', 'invalid');
    const [inv] = await tx.select().from(issuedDocuments).where(and(eq(issuedDocuments.id, input.correctsId), eq(issuedDocuments.kind, 'tax_invoice'))).limit(1);
    if (!inv || inv.orderId !== input.orderId) throw new OrgError('Invoice to credit not found on this booking.', 'not_found');
    const [{ credited }] = (await tx.execute(
      sql`select coalesce(sum(gross), 0)::bigint as credited from issued_documents where kind = 'credit_note' and corrects_id = ${inv.id}::uuid`,
    )) as unknown as [{ credited: string }];
    if (Number(credited) + gross > inv.gross) throw new OrgError('A credit note cannot credit more than is left on the invoice.', 'invalid');
  }
  const seller = await sellerOf(tx, tenantId);
  const number = await nextNumber(tx, input.kind);
  const issuedAt = new Date();
  const contentHash = sha256Hex(canonicalJson({ number, kind: input.kind, issuedAt: issuedAt.toISOString(), currency: input.currency, seller, buyer: input.buyer, lines, net, tax, gross, correctsId: input.correctsId ?? null }));
  const [doc] = await tx
    .insert(issuedDocuments)
    .values({
      tenantId, number, kind: input.kind, orderId: input.orderId, correctsId: input.correctsId ?? null, paymentId: input.paymentId ?? null, issuedAt,
      currency: input.currency, seller, buyer: input.buyer, lines, net, tax, gross, taxRateBp: input.taxRateBp, pricesIncludeTax: input.pricesIncludeTax,
      contentHash, createdByUserId: actor.userId ?? null,
    })
    .returning();

  if (input.kind !== 'receipt') {
    const revenue = new Map<LedgerAccount, number>();
    input.lines.forEach((l, i) => revenue.set(l.revenue ?? 'revenue:rental', (revenue.get(l.revenue ?? 'revenue:rental') ?? 0) + lines[i]!.net));
    const invoice = input.kind === 'tax_invoice';
    // Revenue per account can be negative (a discount line bigger than its account); post it on the other side.
    const revLines = [...revenue].filter(([, v]) => v !== 0).map(([account, v]) => ((v > 0) === invoice ? { account, credit: Math.abs(v) } : { account, debit: Math.abs(v) }));
    await postLedger(tx, tenantId, {
      orderId: input.orderId, currency: input.currency, memo: `${invoice ? 'Tax invoice' : 'Credit note'} ${number}`, source: { type: input.kind, id: doc!.id },
      lines: [
        invoice ? { account: 'receivable:customer', debit: gross } : { account: 'receivable:customer', credit: gross },
        ...revLines,
        invoice ? { account: 'tax:vat_payable', credit: tax } : { account: 'tax:vat_payable', debit: tax },
      ],
    });
  }
  await audit(tx, tenantId, actor, { type: 'document', id: doc!.id }, `document.${input.kind}_issued`, { number, gross, currency: input.currency, orderId: input.orderId });
  return doc!;
}

export async function orderDocuments(tx: Tx, orderId: string) {
  return tx.select().from(issuedDocuments).where(eq(issuedDocuments.orderId, orderId)).orderBy(asc(issuedDocuments.issuedAt));
}

export async function getIssuedDocument(tx: Tx, id: string) {
  const [d] = await tx.select().from(issuedDocuments).where(eq(issuedDocuments.id, id)).limit(1);
  if (!d) throw new OrgError('Document not found.', 'not_found');
  return d;
}

/** Re-hash a stored document and compare (tamper evidence for exports and disputes). */
export function verifyDocument(d: IssuedDocument): boolean {
  return sha256Hex(canonicalJson({ number: d.number, kind: d.kind, issuedAt: d.issuedAt.toISOString(), currency: d.currency, seller: d.seller, buyer: d.buyer, lines: d.lines, net: d.net, tax: d.tax, gross: d.gross, correctsId: d.correctsId ?? null })) === d.contentHash;
}
