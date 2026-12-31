/** Phase F: fee menu, books lock, custom fields, import, tenant repairs, renewal assignee, retention, late-fee wording. */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { sql } from 'drizzle-orm';
import { customerSchema } from '@rental/kernel';
import { schema, setupWorkspace, testDb } from '../testing';
import { withTenant } from '@rental/platform-db';
import { createCustomer } from '@rental/platform';
import { chargeFee, feeSlice } from '../domain/money-rules';
import { P } from '../domain/settings';
import { setPropertySetting } from './config';
import { createLease, createProperty, setFeeTerms, setupTrustAccounting } from './setup';
import { postCharge, recordManualReceipt } from './rent';
import { queueScheduledNotices } from './notices';
import { bookLock, checkImport, customValues, importHistory, renewalBucket, runImport, saveCustomField, saveCustomValues, setBookLock, setRenewalAssignee } from './admin';
import { tenantRepairs, tenantRequestRepair } from './requests';

const app = testDb(process.env.DATABASE_URL!, { max: 4 });
const owner = testDb(process.env.DATABASE_URL_OWNER!, { max: 1 });
const db = app.db;
const run = randomUUID().slice(0, 8);
const actor = { type: 'user' as const, userId: `admin-${run}`, role: 'owner' };
const today = new Date().toISOString().slice(0, 10);
let tenantId = '';
let propertyId = '';
let leaseId = '';
let tenantParty = '';
const q = <T extends Record<string, unknown>>(query: ReturnType<typeof sql>) => withTenant(db, tenantId, async (tx) => Array.from(await tx.execute<T>(query)));

beforeAll(async () => {
  await owner.db.insert(schema.users).values({ id: actor.userId, name: 'Admin', email: `admin-${run}@example.test` });
  tenantId = (await setupWorkspace(db, { userId: actor.userId }, {
    slug: `admin-${run}`, name: 'M and G admin', verticals: ['property'],
    location: { name: 'San Antonio', code: 'SAT', address: { line1: '1 Main', city: 'San Antonio', country: 'US', lat: 29.42, lng: -98.49 } },
  } as Parameters<typeof setupWorkspace>[2])).id;
  await owner.db.execute(sql`update public.tenants set verticals = array_append(verticals, 'property') where id = ${tenantId} and not 'property' = any(verticals)`);
  const bank = { institution: 'Test Bank', title: 'M and G', routingNumber: '111000025', accountNumber: '000123456' };
  await setupTrustAccounting(db, tenantId, actor, { trust: bank, operating: bank });
  const o = (await createCustomer(db, tenantId, actor, customerSchema.parse({ firstName: 'Olive', lastName: 'Owner', email: `olive-${run}@example.test`, address: { country: 'US' } }))).id;
  const p = await createProperty(db, tenantId, actor, { code: `F${run.slice(0, 4)}`, name: 'Fig House', line1: '1 Fig', city: 'San Antonio', region: 'TX', owners: [{ partyId: o, shareBp: 10_000 }], managementBp: 800, startsOn: '2026-01-01' });
  propertyId = p.propertyId;
  tenantParty = (await createCustomer(db, tenantId, actor, customerSchema.parse({ firstName: 'Tess', lastName: 'Tenant', email: `tess-${run}@example.test`, address: { country: 'US' } }))).id;
  leaseId = await createLease(db, tenantId, actor, { unitId: p.unitId, tenantPartyId: tenantParty, startsOn: '2026-01-01', rentMinor: 200_000, termEndsOn: null, chargePlacementFee: false });
});

afterAll(async () => {
  await app.client.end();
  await owner.client.end();
});

describe('fee menu', () => {
  it('works out each mode, never above the rent', () => {
    expect(chargeFee(200_000, { mode: 'percent', bp: 800, flatMinor: 0 })).toBe(16_000);
    expect(chargeFee(200_000, { mode: 'flat', bp: 0, flatMinor: 10_000 })).toBe(10_000);
    expect(chargeFee(200_000, { mode: 'flat_plus_percent', bp: 500, flatMinor: 5_000 })).toBe(15_000);
    expect(chargeFee(200_000, { mode: 'greater_of', bp: 800, flatMinor: 10_000 })).toBe(16_000);
    expect(chargeFee(100_000, { mode: 'greater_of', bp: 800, flatMinor: 10_000 })).toBe(10_000);
    expect(chargeFee(5_000, { mode: 'flat', bp: 0, flatMinor: 10_000 })).toBe(5_000);
  });

  it('partial payments add up to exactly the full fee', () => {
    const t = { mode: 'flat' as const, bp: 0, flatMinor: 10_001 };
    const parts = [feeSlice(200_000, 0, 33_333, t), feeSlice(200_000, 33_333, 66_667, t), feeSlice(200_000, 100_000, 100_000, t)];
    expect(parts.reduce((a, b) => a + b, 0)).toBe(10_001);
    // Percent too: 8% of $1,000.01 in three payments is $80.00, and ten $0.60 payments on $6.00 give $0.48.
    const pct = { mode: 'percent' as const, bp: 800, flatMinor: 0 };
    expect(feeSlice(100_001, 0, 33_334, pct) + feeSlice(100_001, 33_334, 33_334, pct) + feeSlice(100_001, 66_668, 33_333, pct)).toBe(8_000);
    expect(Array.from({ length: 10 }, (_, i) => feeSlice(600, i * 60, 60, pct)).reduce((a, b) => a + b, 0)).toBe(48);
  });

  it('a flat fee applies to rent due after the change', async () => {
    await expect(setFeeTerms(db, tenantId, actor, propertyId, { mode: 'flat', bp: 0, flatMinor: 0 })).rejects.toThrow(/flat fee/);
    await setFeeTerms(db, tenantId, actor, propertyId, { mode: 'flat', bp: 0, flatMinor: 15_000 });
    await postCharge(db, tenantId, actor, { leaseId, code: 'rent', amountMinor: 200_000, dueOn: today });
    await recordManualReceipt(db, tenantId, actor, { leaseId, amountMinor: 100_000, method: 'transfer_in', idempotencyKey: `fee-a-${run}` });
    await recordManualReceipt(db, tenantId, actor, { leaseId, amountMinor: 100_000, method: 'transfer_in', idempotencyKey: `fee-b-${run}` });
    const [f] = await q<{ fee: string }>(sql`select coalesce(sum(debit_minor), 0)::text as fee from platform.journal_lines where memo = 'Management fee'`);
    expect(Number(f!.fee)).toBe(15_000);
    const terms = await q<{ mode: string }>(sql`select fee_mode as mode from property.management_agreements where property_id = ${propertyId} order by lower(term)`);
    expect(terms.map((t) => t.mode).at(-1)).toBe('flat');
  });
});

describe('books lock', () => {
  it('refuses entries dated on or before the lock, and only the owner unlocks', async () => {
    const yesterday = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10);
    await expect(setBookLock(db, tenantId, actor, today)).rejects.toThrow(/yesterday/);
    await setBookLock(db, tenantId, actor, yesterday);
    expect((await bookLock(db, tenantId))!.locked_through).toBe(yesterday);
    await expect(recordManualReceipt(db, tenantId, actor, { leaseId, amountMinor: 1_000, method: 'transfer_in', idempotencyKey: `lock-${run}`, receivedOn: yesterday })).rejects.toThrow(/locked through/);
    await expect(setBookLock(db, tenantId, { ...actor, role: 'admin' }, null)).rejects.toThrow(/business owner/);
    await expect(postCharge(db, tenantId, actor, { leaseId, code: 'rent', amountMinor: 1_000, dueOn: yesterday })).rejects.toThrow(/locked through/);
    // The database refuses too, whatever the app says (QA JG-12).
    const twoDaysAgo = new Date(Date.now() - 2 * 86_400_000).toISOString().slice(0, 10);
    const raw = (s: ReturnType<typeof sql>) => withTenant(db, tenantId, (tx) => tx.execute(s));
    await expect(raw(sql`update property.book_locks set locked_through = ${twoDaysAgo}::date, updated_by = 'someone-else'`)).rejects.toThrow();
    await expect(raw(sql`delete from property.book_locks`)).rejects.toThrow();
    await expect(raw(sql`update property.management_agreements set management_bp = 1 where property_id = ${propertyId} and lower(term) < current_date`)).rejects.toThrow();
    await setBookLock(db, tenantId, actor, null);
    expect(await bookLock(db, tenantId)).toBeNull();
  });
});

describe('custom fields', () => {
  it('defines fields and checks values by kind', async () => {
    const gate = await saveCustomField(db, tenantId, actor, { entity: 'property', label: 'Gate code', kind: 'text' });
    const pool = await saveCustomField(db, tenantId, actor, { entity: 'property', label: 'Pool', kind: 'yes_no' });
    await expect(saveCustomField(db, tenantId, actor, { entity: 'property', label: 'gate code', kind: 'text' })).rejects.toThrow(/already/);
    await expect(saveCustomField(db, tenantId, actor, { entity: 'property', label: 'HOA', kind: 'choice', choices: ['Yes'] })).rejects.toThrow(/two choices/);
    await expect(saveCustomValues(db, tenantId, actor, 'property', propertyId, { [pool]: 'maybe' })).rejects.toThrow(/yes or no/);
    await saveCustomValues(db, tenantId, actor, 'property', propertyId, { [gate]: '#4512', [pool]: 'yes' });
    const v = await customValues(db, tenantId, 'property', propertyId);
    expect(v.map((x) => [x.label, x.value])).toEqual([['Gate code', '#4512'], ['Pool', 'yes']]);
    await saveCustomValues(db, tenantId, actor, 'property', propertyId, { [gate]: '' });
    expect((await customValues(db, tenantId, 'property', propertyId))[0]!.value).toBeNull();
  });
});

describe('import', () => {
  const head = 'code,name,address,city,state,owner_name,owner_email,fee_percent,tenant_name,tenant_email,rent,lease_start,lease_end';
  it('checks every line first, then creates the good ones and skips the rest', async () => {
    expect(() => checkImport('code,name\nA,B')).toThrow(/missing/);
    const csv = [head,
      `I1${run.slice(0, 3)},"Maple Duplex, Unit A",5 Maple,San Antonio,TX,Mo Owner,mo-${run}@example.test,8,Tia Tenant,tia-${run}@example.test,"1,450",2025-06-01,2026-12-31`,
      `I2${run.slice(0, 3)},Birch,7 Birch,San Antonio,TX,Mo Owner,mo-${run}@example.test,10,,,,,`,
      `I3${run.slice(0, 3)},Bad,,San Antonio,TX,Mo Owner,not-an-email,x,,,,,`].join('\n');
    const checks = checkImport(csv);
    expect(checks.map((c) => c.errors.length > 0)).toEqual([false, false, true]);
    const r = await runImport(db, tenantId, actor, csv);
    expect(r).toMatchObject({ rows: 3, created: 2 });
    expect(r.skipped[0]!.line).toBe(4);
    const owners = await q<{ n: number }>(sql`select count(*)::int as n from public.customers where email = ${`mo-${run}@example.test`}`);
    expect(owners[0]!.n).toBe(1);
    const [l] = await q<{ rent: string }>(sql`select l.rent_minor::text as rent from property.leases l join property.properties p on p.id = l.property_id where p.name = 'Maple Duplex, Unit A'`);
    expect(l!.rent).toBe('145000');
    const again = await runImport(db, tenantId, actor, csv);
    expect(again.created).toBe(0);
    expect((await importHistory(db, tenantId)).length).toBe(2);
  });
});

describe('tenant repairs and renewals', () => {
  it('a tenant reports a repair that the office sees', async () => {
    const wo = await tenantRequestRepair(db, tenantId, tenantParty, { title: 'AC not cooling', category: 'hvac', permissionToEnter: true }, [{ bytes: Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1]), mime: 'image/jpeg', filename: 'photo.jpg' }]);
    const [w] = await q<{ source: string; entry_note: string; reported_by_party: string }>(sql`select source, entry_note, reported_by_party from property.work_orders where id = ${wo.id}`);
    expect(w).toMatchObject({ source: 'tenant', reported_by_party: tenantParty });
    expect(w!.entry_note).toMatch(/permission to enter/);
    expect((await tenantRepairs(db, tenantId, tenantParty))[0]!.title).toBe('AC not cooling');
  });

  it('buckets by days left and assigns renewals to a team member', async () => {
    expect([renewalBucket(-3), renewalBucket(10), renewalBucket(45), renewalBucket(80), renewalBucket(150)]).toEqual(['past', '30', '60', '90', 'later']);
    await expect(setRenewalAssignee(db, tenantId, actor, leaseId, 'nobody')).rejects.toThrow(/team/);
    await setRenewalAssignee(db, tenantId, actor, leaseId, actor.userId);
    const [l] = await q<{ who: string }>(sql`select renewal_assignee as who from property.leases where id = ${leaseId}`);
    expect(l!.who).toBe(actor.userId);
  });
});

describe('late-fee wording and retention', () => {
  it('adds the late-fee wording to the rent-late notice', async () => {
    await setPropertySetting(db, tenantId, actor, P.lateFeeMinor.key, 5_000);
    await setPropertySetting(db, tenantId, actor, P.lateFeeGraceDays.key, 3);
    const due = new Date(Date.now() - 10 * 86_400_000).toISOString().slice(0, 10);
    await postCharge(db, tenantId, actor, { leaseId, code: 'rent', amountMinor: 200_000, dueOn: due });
    await queueScheduledNotices(db, tenantId);
    const [m] = await q<{ text: string }>(sql`select meta->'fields'->>'late_fee.text' as text from public.messages where type = 'prop_rent_late' order by created_at desc limit 1`);
    expect(m!.text).toBe('Under your lease, a late fee of $50.00 is charged when rent is still unpaid 3 days after it is due.');
  });

  it('refuses to purge a workspace with recent trust records', async () => {
    const err = await owner.db.execute(sql`delete from public.tenants where id = ${tenantId}`).then(() => null, (e: Error & { cause?: Error }) => String(e.cause?.message ?? e.message));
    expect(err).toMatch(/RETENTION/);
  });
});
