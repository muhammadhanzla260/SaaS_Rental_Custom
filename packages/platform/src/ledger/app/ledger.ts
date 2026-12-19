/**
 * Ledger (C3, double-entry lite). Every money movement posts one balanced entry group; the database
 * refuses an unbalanced group at commit and refuses any update or delete. Balances and the order
 * reconciliation are computed from the entries, never stored.
 *
 * Conventions (amounts in the order's minor units):
 *   invoice issued      Dr receivable:customer gross   Cr revenue:* net, Cr tax:vat_payable tax
 *   credit note         the reverse of the lines it credits
 *   payment taken       Dr cash:gateway|till|bank      Cr receivable:customer
 *   deposit charged     Dr cash:gateway|till           Cr liability:deposit
 *   deposit refunded    Dr liability:deposit           Cr cash:*
 *   payment refunded    Dr receivable:customer         Cr cash:*
 * A card hold moves no money, so it posts nothing until it is captured.
 */
import { and, asc, eq, inArray, sql } from 'drizzle-orm';
import type { AnyDb, TxOf } from '@rental/platform-db';
type Tx = TxOf<AnyDb>;
import { gatewayPayments, issuedDocuments, ledgerEntries, LEDGER_ACCOUNTS, type LedgerAccount } from '@rental/platform-db/schema';
import { OrgError } from '../../errors/contract';

export type Posting = { account: LedgerAccount; debit?: number; credit?: number };

export type LedgerEntry = {
  orderId: string | null;
  currency: string;
  memo: string;
  source: { type: string; id: string | null };
  lines: Posting[];
};

/** Post one balanced entry group. Checked here for a clear error, and again by the database at commit. */
export async function postLedger(tx: Tx, tenantId: string, e: LedgerEntry): Promise<string> {
  const lines = e.lines.filter((l) => (l.debit ?? 0) !== 0 || (l.credit ?? 0) !== 0);
  if (!lines.length) throw new OrgError('Nothing to post.', 'invalid');
  let dr = 0;
  let cr = 0;
  for (const l of lines) {
    if (!LEDGER_ACCOUNTS.includes(l.account)) throw new OrgError(`Unknown ledger account ${l.account}.`, 'invalid');
    const d = l.debit ?? 0;
    const c = l.credit ?? 0;
    if (!Number.isSafeInteger(d) || !Number.isSafeInteger(c) || d < 0 || c < 0 || (d > 0 && c > 0)) throw new OrgError('Each ledger line is a whole, positive debit or credit.', 'invalid');
    dr += d;
    cr += c;
  }
  if (dr !== cr) throw new OrgError(`Ledger entry does not balance (${dr} vs ${cr}).`, 'invalid');
  const group = crypto.randomUUID();
  await tx.insert(ledgerEntries).values(
    lines.map((l) => ({
      tenantId, entryGroup: group, orderId: e.orderId, account: l.account, debit: l.debit ?? 0, credit: l.credit ?? 0,
      currency: e.currency, memo: e.memo.slice(0, 300), sourceType: e.source.type, sourceId: e.source.id,
    })),
  );
  return group;
}

/** Debit minus credit per account for one order (positive = debit balance). */
export async function orderBalances(tx: Tx, orderId: string): Promise<Partial<Record<LedgerAccount, number>>> {
  const rows = await tx
    .select({ account: ledgerEntries.account, bal: sql<string>`sum(${ledgerEntries.debit} - ${ledgerEntries.credit})` })
    .from(ledgerEntries)
    .where(eq(ledgerEntries.orderId, orderId))
    .groupBy(ledgerEntries.account);
  return Object.fromEntries(rows.map((r) => [r.account, Number(r.bal)]));
}

export async function orderLedger(tx: Tx, orderId: string) {
  return tx.select().from(ledgerEntries).where(eq(ledgerEntries.orderId, orderId)).orderBy(asc(ledgerEntries.seq));
}

export type ReconcileCheck = { name: string; expected: number; actual: number; ok: boolean };

/**
 * Does the ledger agree with the payments and documents, to the minor unit?
 *   cash on hand      = captured − refunded over every payment
 *   deposit liability = deposits captured − deposits refunded
 *   customer owes     = invoices − credit notes − (rental payments captured − refunded)
 */
export async function reconcileOrder(tx: Tx, orderId: string) {
  const bal = await orderBalances(tx, orderId);
  const pays = await tx.select().from(gatewayPayments).where(eq(gatewayPayments.orderId, orderId));
  const docs = await tx
    .select({ kind: issuedDocuments.kind, gross: issuedDocuments.gross })
    .from(issuedDocuments)
    .where(and(eq(issuedDocuments.orderId, orderId), inArray(issuedDocuments.kind, ['tax_invoice', 'credit_note'])));
  const net = (p: (typeof pays)[number]) => p.captured - p.refunded;
  const cash = (bal['cash:gateway'] ?? 0) + (bal['cash:till'] ?? 0) + (bal['cash:bank'] ?? 0);
  // Part of a deposit applied to the balance is the customer's payment, no longer a deposit.
  const deposits = pays.filter((p) => p.purpose === 'deposit').reduce((s, p) => s + net(p) - p.applied, 0);
  const settled = pays.filter((p) => p.purpose !== 'deposit').reduce((s, p) => s + net(p), 0) + pays.reduce((s, p) => s + p.applied, 0);
  const invoiced = docs.reduce((s, d) => s + (d.kind === 'tax_invoice' ? d.gross : -d.gross), 0);
  const checks: ReconcileCheck[] = [
    { name: 'Cash on hand', expected: pays.reduce((s, p) => s + net(p), 0), actual: cash },
    { name: 'Deposits held', expected: deposits, actual: -(bal['liability:deposit'] ?? 0) },
    { name: 'Customer owes', expected: invoiced - settled, actual: bal['receivable:customer'] ?? 0 },
  ].map((c) => ({ ...c, ok: c.expected === c.actual }));
  return { ok: checks.every((c) => c.ok), checks, balances: bal };
}
