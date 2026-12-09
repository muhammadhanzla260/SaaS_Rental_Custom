/**
 * Month end: import the trust bank statement, match it to the books, prepare and approve the
 * reconciliation, then issue owner statements. The database computes and checks every figure.
 */
import { createHash } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { z } from 'zod';
import type { Db, Tx } from '../db';
import { type Actor, audit, OrgError, storeFile } from '@rental/platform';
import { P } from '../domain/settings';
import { settingTx } from './config';
import { statementPdfTx } from './statements';
import { run } from './run';
import { notifyApproversTx, notifyPartyTx } from './notices';
import { parseBankCsv } from '../domain/bank-csv';

const rows = async <T extends Record<string, unknown>>(tx: Tx, q: ReturnType<typeof sql>) => Array.from(await tx.execute<T>(q)) as T[];
const periodSchema = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'Pick a month.');

function member(actor: Actor): string {
  if (actor.type !== 'user' || !actor.userId) throw new OrgError('A team member must do this.', 'forbidden');
  return actor.userId;
}

/** The database refuses with "CODE: sentence"; show the sentence. */
async function plain<T>(p: Promise<T>): Promise<T> {
  try {
    return await p;
  } catch (e) {
    const m = /^(RECONCILED|MONTH_OPEN|SECOND_PERSON|DIFFERENCE|NOT_RECONCILED|NOT_FOUND): (.*)$/.exec((e as { cause?: Error }).cause?.message ?? '');
    if (m) throw new OrgError(`${m[2]![0]!.toUpperCase()}${m[2]!.slice(1)}.`, 'invalid');
    throw e;
  }
}

/** Replaces an earlier import of the same month, unless that month is already approved. */
export function importBankStatement(db: Db, tenantId: string, actor: Actor, input: { period: string; opening: number; closing: number; csv: string }) {
  const period = periodSchema.parse(input.period);
  let lines: ReturnType<typeof parseBankCsv>;
  try {
    lines = parseBankCsv(input.csv);
  } catch (e) {
    throw new OrgError((e as Error).message, 'invalid');
  }
  if (lines.some((l) => !l.postedOn.startsWith(period))) throw new OrgError('Every line must be dated in the month you picked.', 'invalid');
  if (input.opening + lines.reduce((s, l) => s + l.amount, 0) !== input.closing) {
    throw new OrgError('Opening balance plus the lines does not equal the closing balance. Check for a missing line.', 'invalid');
  }
  return plain(run(db, tenantId, async (tx) => {
    const by = member(actor);
    const [bank] = await rows<{ id: string }>(tx, sql`select b.id from platform.bank_accounts b join platform.books k on k.bank_account_id = b.id and k.tenant_id = b.tenant_id where k.kind = 'trust'`);
    if (!bank) throw new OrgError('Set up the trust account first.', 'invalid');
    const [previous] = await rows<{ closing: string }>(tx, sql`select closing_minor::text as closing from platform.bank_statements
      where bank_account_id = ${bank.id} and period = to_char(to_date(${period}, 'YYYY-MM') - interval '1 month', 'YYYY-MM')`);
    if (previous && Number(previous.closing) !== input.opening) throw new OrgError("The opening balance must equal last month's closing balance.", 'invalid');
    const [used] = await rows(tx, sql`select 1 from platform.reconciliations r join platform.bank_statements s on s.id = r.statement_id and s.tenant_id = r.tenant_id
      where s.bank_account_id = ${bank.id} and s.period = ${period}`);
    if (used) throw new OrgError('This month already has a reconciliation, so its statement stays.', 'conflict');
    await tx.execute(sql`delete from platform.bank_statements where bank_account_id = ${bank.id} and period = ${period}`);
    const [s] = await rows<{ id: string }>(tx, sql`insert into platform.bank_statements (tenant_id, bank_account_id, period, opening_minor, closing_minor, file_sha256, imported_by)
      values (${tenantId}, ${bank.id}, ${period}, ${input.opening}, ${input.closing}, ${createHash('sha256').update(input.csv).digest('hex')}, ${by}) returning id`);
    for (const l of lines) {
      await tx.execute(sql`insert into platform.bank_statement_lines (tenant_id, statement_id, posted_on, amount_minor, description)
        values (${tenantId}, ${s!.id}, ${l.postedOn}, ${l.amount}, ${l.description})`);
    }
    await audit(tx, tenantId, actor, { type: 'bank_statement', id: s!.id }, 'bank_statement.imported', { period, lines: lines.length });
    return { statementId: s!.id, matched: await autoMatchTx(tx, tenantId, by) };
  }));
}

export type OpenCash = { entryId: string; lineNo: number; date: string; amount: string; kind: string };
export type OpenBankLine = { id: string; date: string; amount: string; description: string | null };

const openCashQuery = sql`
  select j.entry_id as "entryId", j.line_no as "lineNo", e.effective_on::text as date, (j.debit_minor - j.credit_minor)::text as amount, e.kind
  from platform.journal_lines j
  join platform.journal_entries e on e.id = j.entry_id and e.tenant_id = j.tenant_id
  join platform.books b on b.id = e.book_id and b.tenant_id = e.tenant_id and b.kind = 'trust'
  join platform.ledger_accounts a on a.id = j.account_id and a.tenant_id = j.tenant_id and a.is_cash
  where not exists (select 1 from platform.bank_matches m where m.entry_id = j.entry_id and m.line_no = j.line_no and m.tenant_id = j.tenant_id)
  order by e.effective_on, e.entry_no`;
const openBankQuery = sql`
  select b.id, b.posted_on::text as date, b.amount_minor::text as amount, b.description from platform.bank_statement_lines b
  where not exists (select 1 from platform.bank_matches m where m.statement_line_id = b.id and m.tenant_id = b.tenant_id)
  order by b.posted_on, b.id`;

/** Same amount within a week, the closest date first. Anything doubtful is left for a person. */
async function autoMatchTx(tx: Tx, tenantId: string, by: string): Promise<number> {
  const cash = await rows<OpenCash>(tx, openCashQuery);
  const days = (a: string, b: string) => Math.abs(Date.parse(a) - Date.parse(b)) / 86_400_000;
  let n = 0;
  for (const bank of await rows<OpenBankLine>(tx, openBankQuery)) {
    let best = -1;
    cash.forEach((c, i) => {
      if (c.amount === bank.amount && days(c.date, bank.date) <= 7 && (best < 0 || days(c.date, bank.date) < days(cash[best]!.date, bank.date))) best = i;
    });
    if (best < 0) continue;
    const [c] = cash.splice(best, 1);
    await tx.execute(sql`insert into platform.bank_matches (tenant_id, statement_line_id, entry_id, line_no, matched_by) values (${tenantId}, ${bank.id}, ${c!.entryId}, ${c!.lineNo}, ${by})`);
    n++;
  }
  return n;
}

/** One bank line explained by one or several book lines that add up to it. */
export function matchByHand(db: Db, tenantId: string, actor: Actor, bankLineId: string, cashLines: { entryId: string; lineNo: number }[]) {
  return plain(run(db, tenantId, async (tx) => {
    const by = member(actor);
    const bank = (await rows<OpenBankLine>(tx, openBankQuery)).find((b) => b.id === bankLineId);
    const cash = await rows<OpenCash>(tx, openCashQuery);
    const chosen = cashLines.map((c) => cash.find((x) => x.entryId === c.entryId && x.lineNo === c.lineNo));
    if (!bank || !chosen.length || chosen.some((c) => !c)) throw new OrgError('Pick one bank line and the book lines it paid for.', 'invalid');
    if (chosen.reduce((s, c) => s + Number(c!.amount), 0) !== Number(bank.amount)) throw new OrgError('The chosen lines do not add up to the bank line.', 'invalid');
    for (const c of chosen) {
      await tx.execute(sql`insert into platform.bank_matches (tenant_id, statement_line_id, entry_id, line_no, matched_by) values (${tenantId}, ${bank.id}, ${c!.entryId}, ${c!.lineNo}, ${by})`);
    }
    await audit(tx, tenantId, actor, { type: 'bank_statement_line', id: bank.id }, 'bank_line.matched', { lines: chosen.length });
  }));
}

export function prepareReconciliation(db: Db, tenantId: string, actor: Actor, statementId: string) {
  return plain(run(db, tenantId, async (tx) => {
    const by = member(actor);
    await autoMatchTx(tx, tenantId, by);
    const [r] = await rows<{ id: string }>(tx, sql`select platform.prepare_reconciliation(${statementId}, ${by}) as id`);
    await audit(tx, tenantId, actor, { type: 'reconciliation', id: r!.id }, 'reconciliation.prepared');
    const [p] = await rows<{ period: string }>(tx, sql`select period from platform.reconciliations where id = ${r!.id}`);
    await notifyApproversTx(tx, tenantId, { type: 'prop_approval_needed', key: `month:${r!.id}`, path: '/month-end', skipUser: by, what: `The ${p!.period} month end` });
    return r!.id;
  }));
}

export function approveReconciliation(db: Db, tenantId: string, actor: Actor, id: string) {
  return plain(run(db, tenantId, async (tx) => {
    await tx.execute(sql`select platform.approve_reconciliation(${id}, ${member(actor)})`);
    await audit(tx, tenantId, actor, { type: 'reconciliation', id }, 'reconciliation.approved');
  }));
}

export function issueOwnerStatements(db: Db, tenantId: string, actor: Actor, period: string) {
  return plain(run(db, tenantId, async (tx) => {
    const [r] = await rows<{ n: number }>(tx, sql`select property.issue_owner_statements(${periodSchema.parse(period)}, ${member(actor)}) as n`);
    const issued = await rows<{ id: string; owner_party_id: string }>(tx, sql`select id, owner_party_id from property.owner_statements where period = ${period}`);
    const label = new Date(`${period}-15T12:00:00Z`).toLocaleDateString('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' });
    const attach = await settingTx(tx, P.statementPdfEmail);
    for (const s of issued) {
      // The PDF that was sent is kept, so the email can always be matched to the exact file.
      let attachments: { fileId: string }[] | undefined;
      if (attach) {
        const pdf = await statementPdfTx(tx, s.id);
        attachments = [{ fileId: await storeFile(tx, tenantId, actor.userId ?? null, { filename: pdf.filename, mime: 'application/pdf', bytes: pdf.bytes }, 'owner_statement', false) }];
      }
      await notifyPartyTx(tx, tenantId, { type: 'prop_statement_ready', partyId: s.owner_party_id, key: `statement:${s.id}`, portal: 'owner', fields: { 'statement.period': label }, attachments });
    }
    return r!.n;
  }));
}

export type ReconciliationRow = {
  statementId: string; period: string; closing: string; id: string | null; status: string | null; preparedBy: string | null;
  bank: string | null; inTransit: string | null; outstanding: string | null; adjusted: string | null; cash: string | null; clients: string | null; assets: string | null; unmatched: number | null;
};

export function reconciliationOverview(db: Db, tenantId: string) {
  return run(db, tenantId, async (tx) => ({
    months: await rows<ReconciliationRow>(tx, sql`
      select s.id as "statementId", s.period, s.closing_minor::text as closing, r.id, r.status, r.prepared_by as "preparedBy",
        r.bank_balance_minor::text as bank, r.deposits_in_transit_minor::text as "inTransit", r.outstanding_payments_minor::text as outstanding,
        r.adjusted_bank_minor::text as adjusted, r.book_cash_minor::text as cash, r.client_ledgers_minor::text as clients,
        r.book_assets_minor::text as assets, r.unmatched_bank_lines as unmatched
      from platform.bank_statements s left join platform.reconciliations r on r.statement_id = s.id and r.tenant_id = s.tenant_id
      order by s.period desc limit 24`),
    openBank: await rows<OpenBankLine>(tx, openBankQuery),
    openCash: await rows<OpenCash>(tx, openCashQuery),
  }));
}

export type StatementRow = {
  id: string; owner: string; period: string; beginning: string; receipts: string; fees: string; payouts: string; other: string; ending: string;
  lines: { date: string; property: string; amount: number; what: string }[];
};

export function listOwnerStatements(db: Db, tenantId: string, id?: string) {
  return run(db, tenantId, (tx) => rows<StatementRow>(tx, sql`
    select s.id, c.display_name as owner, s.period, s.beginning_minor::text as beginning, s.receipts_minor::text as receipts, s.fees_minor::text as fees,
      s.payouts_minor::text as payouts, s.other_minor::text as other, s.ending_minor::text as ending, s.lines
    from property.owner_statements s join public.customers c on c.id = s.owner_party_id and c.tenant_id = s.tenant_id
    ${id ? sql`where s.id = ${id}` : sql``} order by s.period desc, c.display_name limit 200`));
}
