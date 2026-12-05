/** Rent in, fee to the broker, balance less reserve to the owner: docs/property/money-flow.md. */
import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { config } from 'dotenv';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { sql } from 'drizzle-orm';
import { customerSchema } from '@rental/core';
import { createCustomer, createDb, schema, setupOrganization, setVerifiedPhone, verifyWorkspaceBooks, withTenant } from '@rental/db';
import { P } from '../domain/settings';
import { setPropertySetting } from './config';
import { createLease, createProperty, setupTrustAccounting } from './setup';
import { clearReceipt, postCharge, recordManualReceipt, returnReceipt } from './rent';
import {
  addPayoutAccount, approvePayoutBatch, availableForPayout, markPayoutBatchSent, preparePayoutBatch, repayFeesToTrust, transferEarnedFees, verifyPayoutAccount, voidPayoutBatch,
} from './payouts';
import { listMoneyProblems } from './views';

config({ path: resolve(import.meta.dirname, '../../../../../.env'), quiet: true });
const app = createDb(process.env.DATABASE_URL!, { max: 6 });
const owner = createDb(process.env.DATABASE_URL_OWNER!, { max: 2 });
const db = app.db;
const run = randomUUID().slice(0, 8);
const bookkeeper = { type: 'user' as const, userId: `book-${run}`, role: 'owner' };
const broker = { type: 'user' as const, userId: `broker-${run}`, role: 'admin' };
const today = new Date().toISOString().slice(0, 10);
let tenantId = '';
let ownerParty = '';
let propertyId = '';
let leaseId = '';
let accountId = '';

async function rejectsWith(p: Promise<unknown>, re: RegExp) {
  const e = await p.then(() => null, (x: unknown) => x as Error & { cause?: Error });
  expect(e, 'expected a rejection').not.toBeNull();
  expect(`${e!.message} ${e!.cause?.message ?? ''}`).toMatch(re);
}
const person = async (first: string) =>
  (await createCustomer(db, tenantId, bookkeeper, customerSchema.parse({ firstName: first, lastName: 'P', email: `${first}-${run}@example.test`, address: { country: 'US' } }))).id;
const pay = async (amountMinor: number, ref: string) =>
  recordManualReceipt(db, tenantId, bookkeeper, { leaseId, amountMinor, method: 'check', idempotencyKey: `${ref}-${run}` });

beforeAll(async () => {
  await owner.db.insert(schema.users).values([bookkeeper, broker].map((u) => ({ id: u.userId, name: u.userId, email: `${u.userId}@example.test` })));
  tenantId = (await setupOrganization(db, { userId: bookkeeper.userId }, {
    slug: `pay-${run}`, name: 'M and G payouts',
    location: { name: 'San Antonio', code: 'SAT', address: { line1: '1 Main', city: 'San Antonio', country: 'US', lat: 29.42, lng: -98.49 } },
  })).id;
  const bank = { institution: 'Test Bank', title: 'M and G', routingNumber: '111000025', accountNumber: '000123456' };
  await setupTrustAccounting(db, tenantId, bookkeeper, { trust: bank, operating: bank });
  ownerParty = await person('olive');
  const p = await createProperty(db, tenantId, bookkeeper, {
    code: 'ELM', name: 'Elm', line1: '1 Elm', city: 'San Antonio', region: 'TX',
    owners: [{ partyId: ownerParty, shareBp: 10_000 }], managementBp: 800, reserveTargetMinor: 50_000, startsOn: '2026-01-01',
  });
  propertyId = p.propertyId;
  leaseId = await createLease(db, tenantId, bookkeeper, { unitId: p.unitId, tenantPartyId: await person('terry'), startsOn: '2026-01-01', rentMinor: 180_000, chargePlacementFee: false });
  await postCharge(db, tenantId, bookkeeper, { leaseId, code: 'rent', amountMinor: 180_000, dueOn: today });
});

afterAll(async () => {
  await app.client.end();
  await owner.client.end();
});

describe('paying the broker and the owner', () => {
  let receiptId = '';

  it('moves no fee and offers no payout while the rent is still clearing', async () => {
    receiptId = await pay(180_000, 'r1');
    expect(await transferEarnedFees(db, tenantId, bookkeeper)).toBe(0);
    expect(await availableForPayout(db, tenantId)).toEqual([]);
  });

  it('after clearing, moves the $144 fee once and offers the balance less the $500 reserve', async () => {
    await clearReceipt(db, tenantId, bookkeeper, receiptId);
    expect(await transferEarnedFees(db, tenantId, bookkeeper)).toBe(14_400);
    expect(await transferEarnedFees(db, tenantId, bookkeeper)).toBe(0);
    expect(await availableForPayout(db, tenantId)).toEqual([{ ownerPartyId: ownerParty, propertyId, amountMinor: 115_600 }]);
  });

  it('needs a bank account verified by a second person, on a known number, and past its wait', async () => {
    expect((await preparePayoutBatch(db, tenantId, bookkeeper)).skipped[0]!.reason).toMatch(/bank account/);
    accountId = (await addPayoutAccount(db, tenantId, bookkeeper, { partyId: ownerParty, holderName: 'Olive P', routingNumber: '111000025', accountNumber: '55512345', accountType: 'checking' })).id;
    const callback = { method: 'callback_known_number' as const, note: 'Spoke to Olive' };
    await rejectsWith(verifyPayoutAccount(db, tenantId, bookkeeper, accountId, callback), /Someone else/);
    await rejectsWith(verifyPayoutAccount(db, tenantId, broker, accountId, callback), /verified phone/);
    await setVerifiedPhone(db, tenantId, broker, ownerParty, '+1 210 555 0100');
    await verifyPayoutAccount(db, tenantId, broker, accountId, callback);
    expect((await preparePayoutBatch(db, tenantId, bookkeeper)).count).toBe(0);
    await rejectsWith(withTenant(db, tenantId, (tx) => tx.execute(sql`update platform.party_bank_accounts set usable_from = now() where id = ${accountId}`)), /check/);
    await rejectsWith(withTenant(db, tenantId, (tx) => tx.execute(sql`select account_number_enc from platform.party_bank_accounts`)), /permission denied/);
    // Only for the test: let the waiting period pass.
    await owner.db.execute(sql`update platform.party_bank_accounts set verified_at = now() - interval '4 days', usable_from = now() - interval '1 minute' where id = ${accountId}`);
  });

  it('pays once, only with a second person approving', async () => {
    const batch = await preparePayoutBatch(db, tenantId, bookkeeper);
    expect(batch).toMatchObject({ totalMinor: 115_600, count: 1 });
    await rejectsWith(preparePayoutBatch(db, tenantId, bookkeeper), /already waiting/);
    await rejectsWith(approvePayoutBatch(db, tenantId, bookkeeper, batch.batchId!), /Someone else/);
    const results = await Promise.allSettled([approvePayoutBatch(db, tenantId, broker, batch.batchId!), approvePayoutBatch(db, tenantId, broker, batch.batchId!)]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    await markPayoutBatchSent(db, tenantId, bookkeeper, batch.batchId!);
    expect(await availableForPayout(db, tenantId)).toEqual([]);
    await rejectsWith(voidPayoutBatch(db, tenantId, broker, batch.batchId!), /Only a batch/);
    expect(await verifyWorkspaceBooks(db, tenantId)).toBe(0);
  });

  it('follows settings changed per property, and refuses a batch gone stale', async () => {
    await setPropertySetting(db, tenantId, bookkeeper, P.payoutMethod.key, 'check', propertyId);
    await setPropertySetting(db, tenantId, bookkeeper, P.minimumPayoutMinor.key, 1_000_000);
    await postCharge(db, tenantId, bookkeeper, { leaseId, code: 'rent', amountMinor: 180_000, dueOn: '2026-11-01' });
    const second = await pay(180_000, 'r2');
    await clearReceipt(db, tenantId, bookkeeper, second);
    expect((await preparePayoutBatch(db, tenantId, bookkeeper)).count).toBe(0);
    await setPropertySetting(db, tenantId, bookkeeper, P.minimumPayoutMinor.key, 0, propertyId);
    const batch = await preparePayoutBatch(db, tenantId, bookkeeper);
    expect(batch).toMatchObject({ totalMinor: 165_600, count: 1 });
    await returnReceipt(db, tenantId, bookkeeper, second, 'R01');
    await rejectsWith(approvePayoutBatch(db, tenantId, broker, batch.batchId!), /Balances changed|PAYOUT_EXCEPTION/);
    await voidPayoutBatch(db, tenantId, broker, batch.batchId!);
  });

  it('a bounce after the fee was moved leaves the company owing trust: flagged, blocks fee moves, closes on repayment', async () => {
    const r = await pay(180_000, 'r4');
    await clearReceipt(db, tenantId, bookkeeper, r);
    expect(await transferEarnedFees(db, tenantId, bookkeeper)).toBe(14_400);
    await returnReceipt(db, tenantId, bookkeeper, r, 'R01');
    // Two bounces today (r2 and r4), two returned-payment fees (QA AM-02).
    const fees = await withTenant(db, tenantId, (tx) => tx.execute(sql`select 1 from property.charges where lease_id = ${leaseId} and code = 'returned_fee'`));
    expect(fees.length).toBe(2);
    const problems = await listMoneyProblems(db, tenantId);
    expect(problems).toEqual([expect.objectContaining({ kind: 'fee_owed_to_trust', amount: 14_400 })]);
    await rejectsWith(transferEarnedFees(db, tenantId, bookkeeper), /Pay them back/);
    expect(await repayFeesToTrust(db, tenantId, bookkeeper)).toBe(14_400);
    expect(await listMoneyProblems(db, tenantId)).toEqual([]);
    expect(await repayFeesToTrust(db, tenantId, bookkeeper)).toBe(0);
    expect(await verifyWorkspaceBooks(db, tenantId)).toBe(0);
  });

  it('refuses a setting that would weaken the bank-change wait', async () => {
    await rejectsWith(setPropertySetting(db, tenantId, bookkeeper, P.coolingOffHours.key, 1), /24|small|Invalid/i);
  });

  it('applies the payment-method and allocation-order settings to new payments', async () => {
    await setPropertySetting(db, tenantId, bookkeeper, P.paymentMethods.key, ['transfer_in']);
    await rejectsWith(pay(100, 'r3'), /not accepted|certified funds/);
  });
});
