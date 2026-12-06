/** Month end: three-way reconciliation, the payout gate and owner statements. Uses last month's money. */
import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { config } from 'dotenv';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { sql } from 'drizzle-orm';
import { decideMonthReopen, listMonthReopens, requestMonthReopen } from './records';
import { customerSchema } from '@rental/core';
import { addPartyRole, createCustomer, createDb, postLedgerEntries, schema, setupOrganization, withTenant } from '@rental/db';
import { parseBankCsv } from '../domain/bank-csv';
import { P } from '../domain/settings';
import { setPropertySetting } from './config';
import { createProperty, setupTrustAccounting } from './setup';
import { approvePayoutBatch, preparePayoutBatch } from './payouts';
import {
  approveReconciliation, importBankStatement, issueOwnerStatements, listOwnerStatements, matchByHand, prepareReconciliation, reconciliationOverview,
} from './reconcile';

config({ path: resolve(import.meta.dirname, '../../../../../.env'), quiet: true });
const app = createDb(process.env.DATABASE_URL!, { max: 6 });
const owner = createDb(process.env.DATABASE_URL_OWNER!, { max: 2 });
const db = app.db;
const run = randomUUID().slice(0, 8);
const bookkeeper = { type: 'user' as const, userId: `rb-${run}`, role: 'owner' };
const broker = { type: 'user' as const, userId: `rk-${run}`, role: 'admin' };
const lastMonth = new Date(Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth() - 1, 1)).toISOString().slice(0, 7);
let tenantId = '';
let ownerParty = '';
let propertyId = '';

async function rejectsWith(p: Promise<unknown>, re: RegExp) {
  const e = await p.then(() => null, (x: unknown) => x as Error & { cause?: Error });
  expect(e, 'expected a rejection').not.toBeNull();
  expect(`${e!.message} ${e!.cause?.message ?? ''}`).toMatch(re);
}

beforeAll(async () => {
  await owner.db.insert(schema.users).values([bookkeeper, broker].map((u) => ({ id: u.userId, name: u.userId, email: `${u.userId}@example.test` })));
  tenantId = (await setupOrganization(db, { userId: bookkeeper.userId }, {
    slug: `rec-${run}`, name: 'M and G month end',
    location: { name: 'San Antonio', code: 'SAT', address: { line1: '1 Main', city: 'San Antonio', country: 'US', lat: 29.42, lng: -98.49 } },
  })).id;
  const bank = { institution: 'Test Bank', title: 'M and G', routingNumber: '111000025', accountNumber: '000123456' };
  await setupTrustAccounting(db, tenantId, bookkeeper, { trust: bank, operating: bank });
  ownerParty = (await createCustomer(db, tenantId, bookkeeper, customerSchema.parse({ firstName: 'Olive', lastName: 'Owner', email: `ro-${run}@example.test`, address: { country: 'US' } }))).id;
  await addPartyRole(db, tenantId, bookkeeper, ownerParty, 'owner');
  propertyId = (await createProperty(db, tenantId, bookkeeper, {
    code: 'ELM', name: 'Elm House', line1: '1 Elm', city: 'San Antonio', region: 'TX', owners: [{ partyId: ownerParty, shareBp: 10_000 }], managementBp: 800, startsOn: '2026-01-01',
  })).propertyId;
  await setPropertySetting(db, tenantId, bookkeeper, P.payoutMethod.key, 'check');
  // Money the owner already had at the end of last month: two receipts of $1,000 and $500.
  const [a] = await withTenant(db, tenantId, (tx) => tx.execute<{ book: string; funds: string; cash: string }>(sql`
    select b.id as book, (select id from platform.ledger_accounts where book_id = b.id and code = '2000') as funds,
      (select id from platform.ledger_accounts where book_id = b.id and code = '1000') as cash from platform.books b where b.kind = 'trust'`));
  for (const [amount, day] of [[100_000, '05'], [50_000, '06']] as const) {
    await postLedgerEntries(db, tenantId, [{
      bookId: a!.book, effectiveOn: `${lastMonth}-${day}`, kind: 'opening_balance', idempotencyKey: randomUUID(), postedBy: bookkeeper.userId,
      lines: [{ accountId: a!.cash, debit: amount }, { accountId: a!.funds, credit: amount, partyId: ownerParty, subjectType: 'property', subjectId: propertyId }],
    }]);
  }
});

afterAll(async () => {
  await app.client.end();
  await owner.client.end();
});

const statement = (csv: string, closing: number) => importBankStatement(db, tenantId, bookkeeper, { period: lastMonth, opening: 0, closing, csv });

describe('month end', () => {
  let statementId = '';
  let reconciliationId = '';

  it('reads a bank file and refuses one that does not add up', async () => {
    expect(parseBankCsv('date,amount,description\n2026-11-30,-1156.00,Payout, check 12')).toEqual([{ postedOn: '2026-11-30', amount: -115_600, description: 'Payout, check 12' }]);
    expect(() => parseBankCsv('30/11/2026,10')).toThrow(/Line 1/);
    expect(() => statement(`${lastMonth}-05,1000.00,x`, 1)).toThrow(/closing balance/);
  });

  it('will not pay owners before last month is reconciled', async () => {
    const batch = await preparePayoutBatch(db, tenantId, bookkeeper);
    expect(batch.count).toBe(1);
    await rejectsWith(approvePayoutBatch(db, tenantId, broker, batch.batchId!), /NOT_RECONCILED/);
  });

  it('cannot approve while the bank and the books differ', async () => {
    // The bank shows one deposit of $1,500, so nothing matches by itself.
    ({ statementId } = await statement(`${lastMonth}-07,1500.00,Deposit`, 150_000));
    reconciliationId = await prepareReconciliation(db, tenantId, bookkeeper, statementId);
    await rejectsWith(approveReconciliation(db, tenantId, broker, reconciliationId), /do not agree/);
    await rejectsWith(issueOwnerStatements(db, tenantId, broker, lastMonth), /Approve the reconciliation/);
    await rejectsWith(withTenant(db, tenantId, (tx) => tx.execute(sql`update platform.reconciliations set status = 'approved'`)), /permission denied/);
  });

  it('approves with a second person once matched, and then freezes the month', async () => {
    const open = await reconciliationOverview(db, tenantId);
    await rejectsWith(matchByHand(db, tenantId, bookkeeper, open.openBank[0]!.id, [open.openCash[0]!]), /add up/);
    await matchByHand(db, tenantId, bookkeeper, open.openBank[0]!.id, open.openCash);
    await prepareReconciliation(db, tenantId, bookkeeper, statementId);
    await rejectsWith(approveReconciliation(db, tenantId, bookkeeper, reconciliationId), /Someone else/);
    await approveReconciliation(db, tenantId, broker, reconciliationId);
    expect((await reconciliationOverview(db, tenantId)).months[0]).toMatchObject({ status: 'approved', adjusted: '150000', cash: '150000', clients: '150000' });
    await rejectsWith(withTenant(db, tenantId, (tx) => tx.execute(sql`delete from platform.bank_matches`)), /RECONCILED/);
    await rejectsWith(statement(`${lastMonth}-07,1500.00,Deposit`, 150_000), /statement stays/);
  });

  it('issues each owner one statement that adds up and never changes', async () => {
    expect(await issueOwnerStatements(db, tenantId, broker, lastMonth)).toBe(1);
    expect(await issueOwnerStatements(db, tenantId, broker, lastMonth)).toBe(0);
    const [s] = await listOwnerStatements(db, tenantId);
    expect(s).toMatchObject({ owner: 'Olive Owner', beginning: '0', other: '150000', ending: '150000' });
    expect(s!.lines).toHaveLength(2);
    await rejectsWith(owner.db.execute(sql`update property.owner_statements set ending_minor = ending_minor where id = ${s!.id}`), /IMMUTABLE/);
    // The owner's email carries the statement PDF, kept as a stored file.
    const [m] = await withTenant(db, tenantId, (tx) => tx.execute<{ meta: { attachments?: { fileId: string }[] } }>(sql`select meta from public.messages where type = 'prop_statement_ready' and channel = 'email'`));
    const fileId = m!.meta.attachments![0]!.fileId;
    const [f] = await withTenant(db, tenantId, (tx) => tx.execute<{ mime: string; head: string }>(sql`select mime, convert_from(substring(content from 1 for 8), 'LATIN1') as head from public.files where id = ${fileId}`));
    expect(f).toEqual({ mime: 'application/pdf', head: '%PDF-1.4' });
  });

  it('lets owners be paid once last month is reconciled', async () => {
    const [b] = await withTenant(db, tenantId, (tx) => tx.execute<{ id: string }>(sql`select id from property.payout_batches where status = 'prepared'`));
    await approvePayoutBatch(db, tenantId, broker, b!.id);
  });

  it('reopens an approved month only with a reason and a second person, keeping the approved figures', async () => {
    await rejectsWith(requestMonthReopen(db, tenantId, bookkeeper, reconciliationId, 'short'), /Explain/);
    const reopen = await requestMonthReopen(db, tenantId, bookkeeper, reconciliationId, 'A deposit was matched to the wrong bank line.');
    await rejectsWith(requestMonthReopen(db, tenantId, bookkeeper, reconciliationId, 'A deposit was matched to the wrong bank line.'), /already waiting/);
    await rejectsWith(decideMonthReopen(db, tenantId, bookkeeper, reopen, true), /SECOND_PERSON|Someone else/);
    await decideMonthReopen(db, tenantId, broker, reopen, true);
    expect((await reconciliationOverview(db, tenantId)).months[0]).toMatchObject({ status: 'prepared' });
    const [r] = await listMonthReopens(db, tenantId);
    expect(r).toMatchObject({ status: 'approved', period: lastMonth });
    // Statements already sent stay; the month is approved again by a second person.
    expect(await listOwnerStatements(db, tenantId)).toHaveLength(1);
    await prepareReconciliation(db, tenantId, bookkeeper, statementId);
    await approveReconciliation(db, tenantId, broker, reconciliationId);
    expect((await reconciliationOverview(db, tenantId)).months[0]).toMatchObject({ status: 'approved' });
  });
});
