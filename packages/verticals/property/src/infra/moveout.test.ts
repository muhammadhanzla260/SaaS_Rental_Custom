/** Move-out with a part refund, and late fees judged by the date money was received. */
import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { config } from 'dotenv';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { sql } from 'drizzle-orm';
import { customerSchema } from '@rental/core';
import { createCustomer, createDb, schema, setupOrganization, verifyWorkspaceBooks, withTenant } from '@rental/db';
import { P } from '../domain/settings';
import { setPropertySetting } from './config';
import { uploadDocument } from './documents';
import { chargeLateFees } from './fees';
import { approveDisposition, listMoveOuts, markRefundSent, prepareDisposition, recordKeysAndPossession, recordMoveOut } from './moveout';
import { clearReceipt, postCharge, recordManualReceipt } from './rent';
import { createLease, createProperty, setupTrustAccounting } from './setup';

config({ path: resolve(import.meta.dirname, '../../../../../.env'), quiet: true });
const app = createDb(process.env.DATABASE_URL!, { max: 4 });
const owner = createDb(process.env.DATABASE_URL_OWNER!, { max: 1 });
const db = app.db;
const run = randomUUID().slice(0, 8);
const a = { type: 'user' as const, userId: `mo-a-${run}`, role: 'owner' };
const b = { type: 'user' as const, userId: `mo-b-${run}`, role: 'admin' };
const daysAgo = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString().slice(0, 10);
let tenantId = '';
let leaseId = '';

async function rejectsWith(p: Promise<unknown>, re: RegExp) {
  const e = await p.then(() => null, (x: unknown) => x as Error & { cause?: Error });
  expect(e, 'expected a rejection').not.toBeNull();
  expect(`${e!.message} ${e!.cause?.message ?? ''}`).toMatch(re);
}
const balance = async (code: string) => Number((await withTenant(db, tenantId, (tx) => tx.execute<{ n: string }>(sql`
  select coalesce(sum(x.balance_minor), 0)::text as n from platform.ledger_balances x join platform.ledger_accounts l on l.id = x.account_id
  join platform.books k on k.id = l.book_id and k.kind = 'trust' where l.code = ${code}`)))[0]!.n);

beforeAll(async () => {
  await owner.db.insert(schema.users).values([a, b].map((u) => ({ id: u.userId, name: u.userId, email: `${u.userId}@example.test` })));
  tenantId = (await setupOrganization(db, { userId: a.userId }, {
    slug: `mo-${run}`, name: 'Move out',
    location: { name: 'Austin', code: 'AUS', address: { line1: '1', city: 'Austin', country: 'US', lat: 30, lng: -97 } },
  })).id;
  const bank = { institution: 'Bank', title: 'T', routingNumber: '111000025', accountNumber: '000123456' };
  await setupTrustAccounting(db, tenantId, a, { trust: bank, operating: bank });
  const person = async (who: string) =>
    (await createCustomer(db, tenantId, a, customerSchema.parse({ firstName: who, lastName: 'P', email: `${who}-${run}@example.test`, address: { country: 'US' } }))).id;
  const p = await createProperty(db, tenantId, a, { code: 'H', name: 'Home', line1: '1', city: 'Austin', region: 'TX', owners: [{ partyId: await person('owner'), shareBp: 10_000 }], managementBp: 800, startsOn: '2020-01-01' });
  leaseId = await createLease(db, tenantId, a, { unitId: p.unitId, tenantPartyId: await person('tenant'), startsOn: '2020-01-01', rentMinor: 100_000, chargePlacementFee: false });
});

afterAll(async () => {
  await app.client.end();
  await owner.client.end();
});

describe('date received', () => {
  it('does not charge a late fee for money that arrived in time but was typed in later', async () => {
    await setPropertySetting(db, tenantId, a, P.lateFeeMinor.key, 5_000);
    await postCharge(db, tenantId, a, { leaseId, code: 'rent', amountMinor: 100_000, dueOn: daysAgo(20) });
    await recordManualReceipt(db, tenantId, a, { leaseId, amountMinor: 100_000, method: 'transfer_in', idempotencyKey: `on-time-${run}`, receivedOn: daysAgo(19) });
    expect(await chargeLateFees(db, tenantId, a)).toBe(0);
  });

  it('does charge when it arrived late, even though it is already paid', async () => {
    await postCharge(db, tenantId, a, { leaseId, code: 'rent', amountMinor: 100_000, dueOn: daysAgo(15) });
    await recordManualReceipt(db, tenantId, a, { leaseId, amountMinor: 100_000, method: 'transfer_in', idempotencyKey: `late-${run}`, receivedOn: daysAgo(1) });
    expect(await chargeLateFees(db, tenantId, a)).toBe(1);
  });

  it('refuses a received date in the future or long ago', async () => {
    for (const receivedOn of [daysAgo(-2), daysAgo(200)]) {
      await rejectsWith(recordManualReceipt(db, tenantId, a, { leaseId, amountMinor: 1, method: 'check', idempotencyKey: randomUUID(), receivedOn }), /received date/);
    }
  });
});

describe('move-out', () => {
  it('keeps the deductions for the owner and refunds the rest, with a second person', async () => {
    await postCharge(db, tenantId, a, { leaseId, code: 'deposit', amountMinor: 100_000, dueOn: daysAgo(10) });
    // The late fee is paid first so the deposit gets its full amount.
    const receipt = await recordManualReceipt(db, tenantId, a, { leaseId, amountMinor: 105_000, method: 'check', idempotencyKey: `dep-${run}` });
    await recordMoveOut(db, tenantId, a, { leaseId, surrenderedOn: daysAgo(2), forwardingAddress: '9 New St' });
    await rejectsWith(recordMoveOut(db, tenantId, a, { leaseId, surrenderedOn: daysAgo(2) }), /already ended/);
    const [open] = await listMoveOuts(db, tenantId);
    expect(open).toMatchObject({ status: 'open', heldNow: '100000', overdue: false });

    await rejectsWith(prepareDisposition(db, tenantId, a, open!.id, [{ description: 'Broken window', amountMinor: 30_000 }]), /attach a photo or invoice/);
    await rejectsWith(prepareDisposition(db, tenantId, a, open!.id, [{ description: 'Back rent', amountMinor: 30_000, category: 'unpaid_rent' }]), /cannot be more than that/);
    const invoice = await uploadDocument(db, tenantId, a, { subjectType: 'lease', subjectId: leaseId, kind: 'other', title: 'Glazier invoice' },
      { filename: 'invoice.pdf', mime: 'application/pdf', bytes: Buffer.from('%PDF-1.4 %%EOF') });
    const r = await prepareDisposition(db, tenantId, a, open!.id, [{ description: 'Broken window', amountMinor: 30_000, documentId: invoice }]);
    expect(r).toEqual({ held: 100_000, applied: 30_000, refund: 70_000, balanceDue: 0 });
    await rejectsWith(approveDisposition(db, tenantId, a, open!.id), /Someone else/);
    await rejectsWith(approveDisposition(db, tenantId, b, open!.id), /keys returned/);
    await recordKeysAndPossession(db, tenantId, a, open!.id, { keys: 2, returnedOn: daysAgo(2) });
    await rejectsWith(approveDisposition(db, tenantId, b, open!.id), /INSUFFICIENT_CLIENT_FUNDS/);
    await clearReceipt(db, tenantId, a, receipt);
    const owed = await balance('2000');
    const cash = await balance('1000');
    await approveDisposition(db, tenantId, b, open!.id);
    expect(await balance('2100')).toBe(0);
    expect(await balance('2000')).toBe(owed + 30_000);
    expect(await balance('1000')).toBe(cash - 70_000);
    await markRefundSent(db, tenantId, a, open!.id);
    await rejectsWith(prepareDisposition(db, tenantId, a, open!.id, []), /no longer/);
    await rejectsWith(withTenant(db, tenantId, (tx) => tx.execute(sql`update property.deposit_dispositions set refund_minor = 0, applied_minor = held_minor`)), /cannot change/);
    expect(await verifyWorkspaceBooks(db, tenantId)).toBe(0);
  });
});
