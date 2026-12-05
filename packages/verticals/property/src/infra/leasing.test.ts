import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { config } from 'dotenv';
import { afterAll, describe, expect, it } from 'vitest';
import { sql } from 'drizzle-orm';
import { customerSchema } from '@rental/core';
import { createCustomer, createDb, schema, setupOrganization, verifyWorkspaceBooks, withTenant } from '@rental/db';
import { proratedRent } from '../domain/money-rules';
import { P } from '../domain/settings';
import { setPropertySetting } from './config';
import { billRentDue, decideRenewal, offerRenewal, renewalsDue, rentOnTx } from './leasing';
import { addOwnerFee, listOwnerFees, waiveOwnerFee } from './owner-fees';
import { preparePayoutBatch } from './payouts';
import { clearReceipt, leaseBalance, postCharge, recordManualReceipt } from './rent';
import { createLease, createProperty, setupTrustAccounting } from './setup';

config({ path: resolve(import.meta.dirname, '../../../../../.env'), quiet: true });
const app = createDb(process.env.DATABASE_URL!, { max: 4 });
const owner = createDb(process.env.DATABASE_URL_OWNER!, { max: 1 });
const db = app.db;
const run = randomUUID().slice(0, 8);
const staff = { type: 'user' as const, userId: `lease-${run}`, role: 'owner' };
const addDays = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);

afterAll(async () => {
  await app.client.end();
  await owner.client.end();
});

async function workspace() {
  await owner.db.insert(schema.users).values({ id: staff.userId, name: 'l', email: `${staff.userId}@example.test` }).onConflictDoNothing();
  const tenantId = (await setupOrganization(db, { userId: staff.userId }, {
    slug: `lease-${randomUUID().slice(0, 8)}`, name: 'Leasing',
    location: { name: 'Austin', code: 'AUS', address: { line1: '1', city: 'Austin', country: 'US', lat: 30, lng: -97 } },
  })).id;
  const bank = { institution: 'Bank', title: 'T', routingNumber: '111000025', accountNumber: '000123456' };
  await setupTrustAccounting(db, tenantId, staff, { trust: bank, operating: bank });
  const person = async (who: string) =>
    (await createCustomer(db, tenantId, staff, customerSchema.parse({ firstName: who, lastName: 'P', email: `${who}-${randomUUID().slice(0, 6)}@example.test`, address: { country: 'US' } }))).id;
  const home = async (owners: string[], code = 'H') => createProperty(db, tenantId, staff, {
    code, name: `Home ${code}`, line1: '1', city: 'Austin', region: 'TX', managementBp: 800, startsOn: '2020-01-01',
    owners: owners.map((partyId) => ({ partyId, shareBp: 10_000 / owners.length })),
  });
  const q = <T extends Record<string, unknown>>(query: ReturnType<typeof sql>) => withTenant(db, tenantId, async (tx) => Array.from(await tx.execute<T>(query)));
  const funds = async (party?: string) => Number((await q<{ n: string }>(sql`
    select coalesce(sum(b.balance_minor), 0)::text as n from platform.ledger_balances b join platform.ledger_accounts a on a.id = b.account_id
    where a.code = '2000' ${party ? sql`and b.dim_key like ${'p:' + party + '|%'}` : sql``}`))[0]!.n);
  return { tenantId, person, home, funds, q };
}

describe('placement fee', () => {
  it('is half the first month by default, owed until rent clears, then taken by ownership share', async () => {
    const w = await workspace();
    const [a, b] = [await w.person('ann'), await w.person('bob')];
    const p = await w.home([a, b]);
    const leaseId = await createLease(db, w.tenantId, staff, { unitId: p.unitId, tenantPartyId: await w.person('tenant'), startsOn: '2026-01-01', rentMinor: 180_000 });
    let fees = await listOwnerFees(db, w.tenantId);
    expect(fees).toHaveLength(1);
    expect(fees[0]).toMatchObject({ kind: 'placement', amount: '90000', collected: '0', status: 'open' });

    await postCharge(db, w.tenantId, staff, { leaseId, code: 'rent', amountMinor: 180_000, dueOn: '2026-01-01' });
    const receipt = await recordManualReceipt(db, w.tenantId, staff, { leaseId, amountMinor: 180_000, method: 'check', idempotencyKey: `p-${run}` });
    // A check that has not cleared could bounce: nothing is taken yet.
    expect((await listOwnerFees(db, w.tenantId))[0]!.collected).toBe('0');
    await clearReceipt(db, w.tenantId, staff, receipt);
    fees = await listOwnerFees(db, w.tenantId);
    expect(fees[0]).toMatchObject({ collected: '90000', status: 'collected' });
    // Rent less 8% is 165,600; less the 90,000 fee: 75,600, half each.
    expect(await w.funds(a)).toBe(37_800);
    expect(await w.funds(b)).toBe(37_800);
    expect(await verifyWorkspaceBooks(db, w.tenantId)).toBe(0);
  });

  it('is taken in part when money is short, and each owner never pays more than their share', async () => {
    const w = await workspace();
    const [a, b] = [await w.person('ann'), await w.person('bob')];
    const p = await w.home([a, b]);
    await setPropertySetting(db, w.tenantId, staff, P.placementFeeMode.key, 'flat');
    await setPropertySetting(db, w.tenantId, staff, P.placementFeeMinor.key, 200_000);
    const leaseId = await createLease(db, w.tenantId, staff, { unitId: p.unitId, tenantPartyId: await w.person('tenant'), startsOn: '2026-01-01', rentMinor: 100_000 });
    await postCharge(db, w.tenantId, staff, { leaseId, code: 'rent', amountMinor: 100_000, dueOn: '2026-01-01' });
    await recordManualReceipt(db, w.tenantId, staff, { leaseId, amountMinor: 100_000, method: 'transfer_in', idempotencyKey: `s1-${run}` });
    expect((await listOwnerFees(db, w.tenantId))[0]).toMatchObject({ collected: '92000', status: 'open' });
    expect(await w.funds()).toBe(0);
    await postCharge(db, w.tenantId, staff, { leaseId, code: 'rent', amountMinor: 100_000, dueOn: '2026-02-01' });
    await recordManualReceipt(db, w.tenantId, staff, { leaseId, amountMinor: 100_000, method: 'transfer_in', idempotencyKey: `s2-${run}` });
    expect((await listOwnerFees(db, w.tenantId))[0]).toMatchObject({ collected: '184000', status: 'open' });
    await postCharge(db, w.tenantId, staff, { leaseId, code: 'rent', amountMinor: 100_000, dueOn: '2026-03-01' });
    await recordManualReceipt(db, w.tenantId, staff, { leaseId, amountMinor: 100_000, method: 'transfer_in', idempotencyKey: `s3-${run}` });
    expect((await listOwnerFees(db, w.tenantId))[0]).toMatchObject({ collected: '200000', status: 'collected' });
    expect(await w.funds(a)).toBe(38_000);
    expect(await w.funds(b)).toBe(38_000);
    expect(await verifyWorkspaceBooks(db, w.tenantId)).toBe(0);
  });

  it('is skipped for a tenant already in place, and can be waived or added by hand', async () => {
    const w = await workspace();
    const o = await w.person('owner');
    const p = await w.home([o]);
    await createLease(db, w.tenantId, staff, { unitId: p.unitId, tenantPartyId: await w.person('tenant'), startsOn: '2026-01-01', rentMinor: 100_000, chargePlacementFee: false });
    expect(await listOwnerFees(db, w.tenantId)).toHaveLength(0);
    const id = await addOwnerFee(db, w.tenantId, staff, { propertyId: p.propertyId, description: 'Inspection', amountMinor: 7_500 });
    await expect(waiveOwnerFee(db, w.tenantId, staff, id!, 'x')).rejects.toThrow();
    await waiveOwnerFee(db, w.tenantId, staff, id!, 'Goodwill');
    await expect(waiveOwnerFee(db, w.tenantId, staff, id!, 'Again')).rejects.toThrow(/open fee/);
    expect((await listOwnerFees(db, w.tenantId))[0]).toMatchObject({ status: 'waived' });
  });

  it('comes out before an owner payout', async () => {
    const w = await workspace();
    const o = await w.person('owner');
    const p = await w.home([o]);
    await setPropertySetting(db, w.tenantId, staff, P.payoutMethod.key, 'check');
    const leaseId = await createLease(db, w.tenantId, staff, { unitId: p.unitId, tenantPartyId: await w.person('tenant'), startsOn: '2026-01-01', rentMinor: 100_000, chargePlacementFee: false });
    await postCharge(db, w.tenantId, staff, { leaseId, code: 'rent', amountMinor: 100_000, dueOn: '2026-01-01' });
    await recordManualReceipt(db, w.tenantId, staff, { leaseId, amountMinor: 100_000, method: 'transfer_in', idempotencyKey: `po-${run}` });
    // Fee added straight into the table, as if the money was short when it was earned.
    await w.q(sql`insert into property.owner_fees (tenant_id, property_id, kind, description, amount_minor, source_key, created_by)
      values (${w.tenantId}, ${p.propertyId}, 'other', 'Inspection', 10000, ${'t-' + run}, 'test')`);
    const batch = await preparePayoutBatch(db, w.tenantId, staff);
    // 92,000 less the 10,000 fee (no reserve on this home).
    expect(batch.totalMinor).toBe(82_000);
  });
});

describe('renewals', () => {
  it('lists leases ending soon, takes one offer at a time, and on acceptance changes the rent from its start and charges the owner', async () => {
    const w = await workspace();
    const o = await w.person('owner');
    const p = await w.home([o]);
    const endsOn = addDays(40);
    const leaseId = await createLease(db, w.tenantId, staff, { unitId: p.unitId, tenantPartyId: await w.person('tenant'), startsOn: '2025-06-01', rentMinor: 150_000, termEndsOn: endsOn, chargePlacementFee: false });
    const due = await renewalsDue(db, w.tenantId);
    expect(due).toHaveLength(1);
    expect(due[0]).toMatchObject({ leaseId, endsOn, offer: null });

    const newEnd = addDays(40 + 365);
    const termId = await offerRenewal(db, w.tenantId, staff, { leaseId, rentMinor: 160_000, endsOn: newEnd });
    await expect(offerRenewal(db, w.tenantId, staff, { leaseId, rentMinor: 170_000 })).rejects.toThrow(/open renewal/);
    expect((await renewalsDue(db, w.tenantId))[0]!.offer).toMatchObject({ id: termId, startsOn: addDays(41), rent: '160000' });

    await decideRenewal(db, w.tenantId, staff, termId, 'accepted');
    await expect(decideRenewal(db, w.tenantId, staff, termId, 'declined')).rejects.toThrow(/already answered/);
    expect(await withTenant(db, w.tenantId, (tx) => rentOnTx(tx, leaseId, endsOn))).toBe(150_000);
    expect(await withTenant(db, w.tenantId, (tx) => rentOnTx(tx, leaseId, addDays(41)))).toBe(160_000);
    expect(await listOwnerFees(db, w.tenantId)).toMatchObject([{ kind: 'renewal', amount: '20000', status: 'open' }]);
    expect(await renewalsDue(db, w.tenantId)).toHaveLength(0);
    // History cannot be rewritten, even by the app's own database role.
    await expect(w.q(sql`update property.lease_terms set rent_minor = 1 where id = ${termId}`)).rejects.toThrow();
    await expect(w.q(sql`delete from property.lease_terms where id = ${termId}`)).rejects.toThrow();
  });

  it('refuses to accept a lapsed offer', async () => {
    const w = await workspace();
    const o = await w.person('owner');
    const p = await w.home([o]);
    const leaseId = await createLease(db, w.tenantId, staff, { unitId: p.unitId, tenantPartyId: await w.person('tenant'), startsOn: '2025-06-01', rentMinor: 150_000, termEndsOn: addDays(10), chargePlacementFee: false });
    const termId = await offerRenewal(db, w.tenantId, staff, { leaseId, rentMinor: 155_000, endsOn: addDays(375) });
    await owner.client`update property.lease_terms set offer_expires_on = current_date - 2 where id = ${termId}`;
    await expect(decideRenewal(db, w.tenantId, staff, termId, 'accepted')).rejects.toThrow(/lapsed/);
    await decideRenewal(db, w.tenantId, staff, termId, 'withdrawn');
    await offerRenewal(db, w.tenantId, staff, { leaseId, rentMinor: 155_000, endsOn: addDays(375) });
  });
});

describe('automatic rent bills', () => {
  it('bills each lease once, prorates a mid-month start, and stays off where turned off', async () => {
    const w = await workspace();
    const o = await w.person('owner');
    const p1 = await w.home([o], 'A');
    const p2 = await w.home([o], 'B');
    const p3 = await w.home([o], 'C');
    await setPropertySetting(db, w.tenantId, staff, P.billDaysAhead.key, 20);
    const old = await createLease(db, w.tenantId, staff, { unitId: p1.unitId, tenantPartyId: await w.person('t1'), startsOn: '2024-01-01', rentMinor: 100_000, chargePlacementFee: false });
    const start = addDays(3);
    const fresh = await createLease(db, w.tenantId, staff, { unitId: p2.unitId, tenantPartyId: await w.person('t2'), startsOn: start, rentMinor: 300_000, chargePlacementFee: false });
    await createLease(db, w.tenantId, staff, { unitId: p3.unitId, tenantPartyId: await w.person('t3'), startsOn: '2024-01-01', rentMinor: 100_000, chargePlacementFee: false });
    await setPropertySetting(db, w.tenantId, staff, P.autoBillRent.key, false, p3.propertyId);

    const system = { type: 'system' as const };
    const first = await billRentDue(db, w.tenantId, system);
    expect(first).toBeGreaterThanOrEqual(2);
    expect(await billRentDue(db, w.tenantId, system)).toBe(0);
    const bills = await w.q<{ lease_id: string; amount: string; due: string }>(sql`select lease_id, amount_minor::text as amount, due_on::text as due from property.charges order by due_on`);
    expect(bills.filter((b) => b.lease_id === old).length).toBeGreaterThanOrEqual(1);
    const firstFresh = bills.find((b) => b.lease_id === fresh)!;
    const day = Number(start.slice(8));
    const [y, m] = [Number(start.slice(0, 4)), Number(start.slice(5, 7))];
    expect(firstFresh.due).toBe(start);
    expect(Number(firstFresh.amount)).toBe(day === 1 ? 300_000 : proratedRent(300_000, day, new Date(Date.UTC(y, m, 0)).getUTCDate()));
    expect(await leaseBalance(db, w.tenantId, old)).toBeGreaterThan(0);
    expect((await w.q(sql`select 1 from property.charges c join property.leases l on l.id = c.lease_id where l.property_id = ${p3.propertyId}`)).length).toBe(0);
  });
});
