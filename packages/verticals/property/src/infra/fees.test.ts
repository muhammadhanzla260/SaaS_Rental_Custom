import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { config } from 'dotenv';
import { afterAll, describe, expect, it } from 'vitest';
import { sql } from 'drizzle-orm';
import { customerSchema } from '@rental/core';
import { createCustomer, createDb, postLedgerEntries, schema, setupOrganization, verifyWorkspaceBooks, withTenant } from '@rental/db';
import { lateFeeAmount } from '../domain/late-fee';
import { P } from '../domain/settings';
import { setPropertySetting } from './config';
import { chargeLateFees, chargeMinimumFees } from './fees';
import { createLease, createProperty, setupTrustAccounting } from './setup';
import { leaseBalance, postCharge, recordManualReceipt } from './rent';

config({ path: resolve(import.meta.dirname, '../../../../../.env'), quiet: true });
const app = createDb(process.env.DATABASE_URL!, { max: 4 });
const owner = createDb(process.env.DATABASE_URL_OWNER!, { max: 1 });
const db = app.db;
const run = randomUUID().slice(0, 8);
const staff = { type: 'user' as const, userId: `fee-${run}`, role: 'owner' };
const now = new Date();
const lastMonth = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1)).toISOString().slice(0, 7);

afterAll(async () => {
  await app.client.end();
  await owner.client.end();
});

async function home(rent: number, minimumMinor: number) {
  await owner.db.insert(schema.users).values({ id: staff.userId, name: 'f', email: `${staff.userId}@example.test` }).onConflictDoNothing();
  const tenantId = (await setupOrganization(db, { userId: staff.userId }, {
    slug: `fee-${randomUUID().slice(0, 8)}`, name: 'Fees',
    location: { name: 'Austin', code: 'AUS', address: { line1: '1', city: 'Austin', country: 'US', lat: 30, lng: -97 } },
  })).id;
  const bank = { institution: 'Bank', title: 'T', routingNumber: '111000025', accountNumber: '000123456' };
  await setupTrustAccounting(db, tenantId, staff, { trust: bank, operating: bank });
  const person = async (who: string) =>
    (await createCustomer(db, tenantId, staff, customerSchema.parse({ firstName: who, lastName: 'P', email: `${who}-${randomUUID().slice(0, 6)}@example.test`, address: { country: 'US' } }))).id;
  const ownerParty = await person('owner');
  const p = await createProperty(db, tenantId, staff, { code: 'H', name: 'Home', line1: '1', city: 'Austin', region: 'TX', owners: [{ partyId: ownerParty, shareBp: 10_000 }], managementBp: 800, minimumMinor, startsOn: '2020-01-01' });
  const leaseId = await createLease(db, tenantId, staff, { unitId: p.unitId, tenantPartyId: await person('tenant'), startsOn: '2020-01-01', rentMinor: rent, chargePlacementFee: false });
  const funds = async () => Number((await withTenant(db, tenantId, (tx) => tx.execute<{ n: string }>(sql`
    select coalesce(sum(b.balance_minor), 0)::text as n from platform.ledger_balances b join platform.ledger_accounts a on a.id = b.account_id where a.code = '2000'`)))[0]!.n);
  return { tenantId, leaseId, ownerParty, propertyId: p.propertyId, funds };
}

describe('late fees', () => {
  it('is capped by a share of the rent', () => {
    expect(lateFeeAmount(180_000, 5_000, 1_000)).toBe(5_000);
    expect(lateFeeAmount(100_000, 50_000, 1_000)).toBe(10_000);
    expect(lateFeeAmount(100_000, 0, 1_000)).toBe(0);
  });

  it('is off until set, waits out the grace days, and is charged once', async () => {
    const h = await home(180_000, 0);
    const old = new Date(Date.now() - 20 * 86_400_000).toISOString().slice(0, 10);
    const recent = new Date(Date.now() - 1 * 86_400_000).toISOString().slice(0, 10);
    await postCharge(db, h.tenantId, staff, { leaseId: h.leaseId, code: 'rent', amountMinor: 180_000, dueOn: old });
    await postCharge(db, h.tenantId, staff, { leaseId: h.leaseId, code: 'rent', amountMinor: 180_000, dueOn: recent });
    expect(await chargeLateFees(db, h.tenantId, staff)).toBe(0);
    await setPropertySetting(db, h.tenantId, staff, P.lateFeeMinor.key, 5_000);
    await setPropertySetting(db, h.tenantId, staff, P.lateFeeCompanyBp.key, 5_000);
    expect(await chargeLateFees(db, h.tenantId, staff)).toBe(1);
    expect(await chargeLateFees(db, h.tenantId, staff)).toBe(0);
    expect(await leaseBalance(db, h.tenantId, h.leaseId)).toBe(365_000);
    await recordManualReceipt(db, h.tenantId, staff, { leaseId: h.leaseId, amountMinor: 365_000, method: 'transfer_in', idempotencyKey: `l-${run}` });
    expect(await leaseBalance(db, h.tenantId, h.leaseId)).toBe(0);
    // Two rents less 8% each, plus half of the late fee; the other half is the broker's.
    expect(await h.funds()).toBe(2 * 165_600 + 2_500);
    expect(await verifyWorkspaceBooks(db, h.tenantId)).toBe(0);
  });

  it('refuses a grace period shorter than the minimum', async () => {
    const h = await home(1_000, 0);
    await expect(setPropertySetting(db, h.tenantId, staff, P.lateFeeGraceDays.key, 1)).rejects.toThrow();
  });
});

describe('minimum management fee', () => {
  it('tops a finished month up to the minimum, once, and not beyond what was collected', async () => {
    const h = await home(100_000, 12_500);
    await postCharge(db, h.tenantId, staff, { leaseId: h.leaseId, code: 'rent', amountMinor: 100_000, dueOn: `${lastMonth}-01` });
    await recordManualReceipt(db, h.tenantId, staff, { leaseId: h.leaseId, amountMinor: 100_000, method: 'transfer_in', idempotencyKey: `m-${run}` });
    expect(await h.funds()).toBe(92_000);
    await expect(chargeMinimumFees(db, h.tenantId, staff, new Date().toISOString().slice(0, 7))).rejects.toThrow(/not ended/);
    // The rent above is dated this month, so move its books entry into last month for the run.
    await owner.client.begin(async (s) => {
      await s`set local session_replication_role = replica`;
      await s`insert into platform.ledger_periods (tenant_id, book_id, period) select distinct tenant_id, book_id, ${lastMonth} from platform.journal_entries where tenant_id = ${h.tenantId} on conflict do nothing`;
      await s`update platform.journal_entries set period = ${lastMonth} where tenant_id = ${h.tenantId}`;
    });
    expect(await chargeMinimumFees(db, h.tenantId, staff, lastMonth)).toEqual({ properties: 1, chargedMinor: 4_500 });
    expect(await chargeMinimumFees(db, h.tenantId, staff, lastMonth)).toEqual({ properties: 0, chargedMinor: 0 });
    expect(await h.funds()).toBe(87_500);
    await expect(postLedgerEntries(db, h.tenantId, [])).rejects.toThrow();
  });
});
