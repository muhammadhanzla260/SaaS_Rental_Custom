/**
 * Typed access to the double-entry ledger (property plan PM0-05 to PM0-07). The rules live in the
 * database (migrations 0072, 0073); this file only shapes the calls. Not the order ledger (ledger.ts).
 */
import { sql } from 'drizzle-orm';
import { z } from 'zod';
import type { Db, Tx } from '../db';
import { withTenant } from '@rental/platform-db';

const dims = {
  partyId: z.uuid().optional(),
  subjectType: z.string().min(1).optional(),
  subjectId: z.uuid().optional(),
};
const amount = z.number().int().positive().max(Number.MAX_SAFE_INTEGER);

const lineSchema = z
  .object({ accountId: z.uuid(), debit: amount.optional(), credit: amount.optional(), memo: z.string().optional(), ...dims })
  .strict();

const entrySchema = z
  .object({
    bookId: z.uuid(),
    effectiveOn: z.iso.date(),
    kind: z.string().min(1),
    idempotencyKey: z.string().min(1),
    postedBy: z.string().min(1),
    memo: z.string().optional(),
    /** False only for money nobody chose to move (a return, a bank fee). */
    voluntary: z.boolean().optional(),
    lines: z.array(lineSchema).min(2),
    holds: z
      .array(z.object({ accountId: z.uuid(), amountMinor: amount, reason: z.enum(['uncleared_receipt', 'dispute', 'manual']), releaseAt: z.iso.datetime(), ...dims }).strict())
      .optional(),
  })
  .strict();

export type TrustEntry = z.input<typeof entrySchema>;

/** Post entries together (all or nothing) inside the caller's tenant transaction. */
export async function postLedgerEntriesTx(tx: Tx, entries: TrustEntry[]): Promise<string[]> {
  const parsed = z.array(entrySchema).min(1).parse(entries);
  const rows = await tx.execute<{ id: string }>(
    sql`select unnest(platform.post_entries(${JSON.stringify(parsed)}::text::jsonb)) as id`,
  );
  return Array.from(rows, (r) => r.id);
}

export function postLedgerEntries(db: Db, tenantId: string, entries: TrustEntry[]) {
  return withTenant(db, tenantId, (tx) => postLedgerEntriesTx(tx, entries));
}

export function reverseLedgerEntry(db: Db, tenantId: string, a: { entryId: string; reason: string; idempotencyKey: string; postedBy: string; voluntary?: boolean }) {
  return withTenant(db, tenantId, async (tx) => {
    const rows = await tx.execute<{ id: string }>(
      sql`select platform.reverse_entry(${a.entryId}, ${a.reason}, ${a.idempotencyKey}, ${a.postedBy}, ${a.voluntary ?? true}) as id`,
    );
    return rows[0]!.id;
  });
}

export function releaseLedgerHold(db: Db, tenantId: string, holdId: string, reason: string) {
  return withTenant(db, tenantId, async (tx) => {
    await tx.execute(sql`select platform.release_hold(${holdId}, ${reason})`);
  });
}

export function closeLedgerPeriod(db: Db, tenantId: string, bookId: string, period: string, closedBy: string) {
  return withTenant(db, tenantId, async (tx) => {
    await tx.execute(sql`select platform.close_period(${bookId}, ${period}, ${closedBy})`);
  });
}

/** Number of problems found; each is also recorded as an exception. */
export function verifyLedger(db: Db, tenantId: string, bookId: string) {
  return withTenant(db, tenantId, async (tx) => {
    const rows = await tx.execute<{ n: number }>(sql`select platform.verify_ledger(${bookId}) as n`);
    return rows[0]!.n;
  });
}

type AccountSeed = {
  code: string;
  name: string;
  type: 'asset' | 'liability' | 'equity' | 'income' | 'expense';
  subledger?: 'none' | 'party' | 'subject' | 'party_subject';
  partyRole?: string;
  subjectType?: string;
  clientFunds?: boolean;
  isCash?: boolean;
};

/** Data-model section 3.4. */
export const TRUST_CHART: readonly AccountSeed[] = [
  { code: '1000', name: 'Trust cash', type: 'asset', isCash: true },
  { code: '1010', name: 'Undeposited funds', type: 'asset' },
  { code: '1020', name: 'Processor clearing', type: 'asset' },
  { code: '2000', name: 'Owner funds', type: 'liability', subledger: 'party_subject', partyRole: 'owner', subjectType: 'property', clientFunds: true },
  { code: '2100', name: 'Tenant security deposits', type: 'liability', subledger: 'party_subject', partyRole: 'tenant', subjectType: 'lease', clientFunds: true },
  { code: '2110', name: 'Prepaid rent', type: 'liability', subledger: 'subject', subjectType: 'lease', clientFunds: true },
  { code: '2200', name: 'Application deposits', type: 'liability', subledger: 'party_subject', partyRole: 'applicant', subjectType: 'application', clientFunds: true },
  { code: '2300', name: 'Vendor payables', type: 'liability', subledger: 'party_subject', partyRole: 'vendor', subjectType: 'property', clientFunds: true },
  { code: '2400', name: 'Due to operating', type: 'liability' },
  { code: '2900', name: 'Suspense', type: 'liability' },
];

export const OPERATING_CHART: readonly AccountSeed[] = [
  { code: '1000', name: 'Operating cash', type: 'asset', isCash: true },
  { code: '1100', name: 'Due from trust', type: 'asset' },
  { code: '1200', name: 'Due from owners', type: 'asset', subledger: 'party', partyRole: 'owner' },
  { code: '2000', name: 'Company advances to trust', type: 'liability' },
  { code: '4000', name: 'Management fees', type: 'income' },
  { code: '4010', name: 'Placement fees', type: 'income' },
  { code: '4020', name: 'Renewal fees', type: 'income' },
  { code: '4030', name: 'Late fees (company share)', type: 'income' },
  { code: '4040', name: 'Application fees', type: 'income' },
  { code: '4050', name: 'Maintenance markup', type: 'income' },
  { code: '5000', name: 'Processor fees', type: 'expense' },
  { code: '5010', name: 'Bank fees', type: 'expense' },
];

/** Create the standard accounts of a new book. Returns account ids by code. */
export async function seedChartTx(tx: Tx, tenantId: string, bookId: string, chart: readonly AccountSeed[]): Promise<Record<string, string>> {
  const ids: Record<string, string> = {};
  for (const a of chart) {
    const rows = await tx.execute<{ id: string }>(sql`
      insert into platform.ledger_accounts (tenant_id, book_id, code, name, type, subledger, party_role, subject_type, client_funds, is_cash)
      values (${tenantId}, ${bookId}, ${a.code}, ${a.name}, ${a.type}, ${a.subledger ?? 'none'}, ${a.partyRole ?? null}, ${a.subjectType ?? null}, ${a.clientFunds ?? false}, ${a.isCash ?? false})
      returning id`);
    ids[a.code] = rows[0]!.id;
  }
  return ids;
}

/** The nightly check of every book of one workspace. Returns the total number of problems. */
export async function verifyWorkspaceBooks(db: Db, tenantId: string): Promise<number> {
  const books = await withTenant(db, tenantId, async (tx) => Array.from(await tx.execute<{ id: string }>(sql`select id from platform.books`)));
  let problems = 0;
  for (const b of books) problems += await verifyLedger(db, tenantId, b.id);
  return problems;
}
