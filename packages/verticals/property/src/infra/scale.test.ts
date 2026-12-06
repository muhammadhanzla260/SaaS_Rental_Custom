/** QA AC-02 to AC-04: many payments at once, batch jobs that do not block payments, and paged lists. */
import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { config } from 'dotenv';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { sql } from 'drizzle-orm';
import { customerSchema } from '@rental/core';
import { createCustomer, createDb, schema, setupOrganization, withTenant } from '@rental/db';
import { createLease, createProperty, setupTrustAccounting } from './setup';
import { postCharge, recordManualReceipt } from './rent';
import { billRentDue } from './leasing';
import { leaseChoices, listLeases, listReceipts } from './views';
import { lockMoneyOut } from './locks';
import { run as runTx } from './run';

config({ path: resolve(import.meta.dirname, '../../../../../.env'), quiet: true });
const app = createDb(process.env.DATABASE_URL!, { max: 12 });
const owner = createDb(process.env.DATABASE_URL_OWNER!, { max: 1 });
const db = app.db;
const run = randomUUID().slice(0, 8);
const actor = { type: 'user' as const, userId: `scale-${run}`, role: 'owner' };
const HOMES = 10;
let tenantId = '';
const leases: string[] = [];

beforeAll(async () => {
  await owner.db.insert(schema.users).values([{ id: actor.userId, name: 'Scale', email: `scale-${run}@example.test` }]);
  tenantId = (await setupOrganization(db, { userId: actor.userId }, {
    slug: `scale-${run}`, name: 'Scale test', verticals: ['property'],
    location: { name: 'San Antonio', code: 'SAT', address: { line1: '1 Main', city: 'San Antonio', country: 'US', lat: 29.42, lng: -98.49 } },
  } as Parameters<typeof setupOrganization>[2])).id;
  await owner.db.execute(sql`update public.tenants set verticals = array_append(verticals, 'property') where id = ${tenantId} and not 'property' = any(verticals)`);
  const bank = { institution: 'Test Bank', title: 'Scale', routingNumber: '111000025', accountNumber: '000123456' };
  await setupTrustAccounting(db, tenantId, actor, { trust: bank, operating: bank });
  const o = (await createCustomer(db, tenantId, actor, customerSchema.parse({ firstName: 'Olive', lastName: 'Owner', email: `o-${run}@example.test`, address: { country: 'US' } }))).id;
  for (let i = 0; i < HOMES; i++) {
    const t = (await createCustomer(db, tenantId, actor, customerSchema.parse({ firstName: `Tenant${i}`, lastName: i % 2 ? 'Odd' : 'Even', email: `t${i}-${run}@example.test`, address: { country: 'US' } }))).id;
    const p = await createProperty(db, tenantId, actor, { code: `S${i}${run.slice(0, 3)}`, name: `Home ${i}`, line1: `${i} Elm`, city: 'San Antonio', region: 'TX', owners: [{ partyId: o, shareBp: 10_000 }], managementBp: 800, startsOn: '2026-01-01' });
    leases.push(await createLease(db, tenantId, actor, { unitId: p.unitId, tenantPartyId: t, startsOn: '2026-01-01', rentMinor: 150_000, chargePlacementFee: false }));
  }
}, 120_000);

afterAll(async () => {
  await app.client.end();
  await owner.client.end();
});

describe('many payments at once (AC-02)', () => {
  it('records payments on different leases side by side without a single failure', async () => {
    const day = (await withTenant(db, tenantId, async (tx) => Array.from(await tx.execute<{ d: string }>(sql`select current_date::text as d`))))[0]!.d;
    for (const l of leases) await postCharge(db, tenantId, actor, { leaseId: l, code: 'rent', amountMinor: 150_000, dueOn: day });
    const results = await Promise.allSettled(leases.map((l, i) => recordManualReceipt(db, tenantId, actor, { leaseId: l, amountMinor: 150_000, method: 'transfer_in', idempotencyKey: `c-${run}-${i}` })));
    expect(results.filter((r) => r.status === 'rejected')).toEqual([]);
  }, 60_000);

  it('waits for a payout run and then goes ahead, or says plainly to try again', async () => {
    // A long money-out transaction holds the lock; a payment waits for it rather than failing at once.
    let release!: () => void;
    const held = new Promise<void>((r) => { release = r; });
    const payout = runTx(db, tenantId, async (tx) => { await lockMoneyOut(tx); await held; });
    await new Promise((r) => setTimeout(r, 200));
    const pay = recordManualReceipt(db, tenantId, actor, { leaseId: leases[0]!, amountMinor: 1_000, method: 'check', idempotencyKey: `w-${run}` });
    setTimeout(release, 1_000);
    await expect(pay).resolves.toBeTruthy();
    await payout;
  }, 30_000);
});

describe('batch jobs (AC-03)', () => {
  it('bills rent lease by lease, never twice, while payments keep going', async () => {
    const [first] = await Promise.all([
      billRentDue(db, tenantId, { type: 'system' }),
      recordManualReceipt(db, tenantId, actor, { leaseId: leases[1]!, amountMinor: 2_000, method: 'check', idempotencyKey: `b-${run}` }),
    ]);
    expect(first).toBeGreaterThanOrEqual(0);
    expect(await billRentDue(db, tenantId, { type: 'system' })).toBe(0);
  }, 60_000);
});

describe('paged lists (AC-04)', () => {
  it('pages and searches leases, and keeps a light pick list', async () => {
    const p1 = await listLeases(db, tenantId, { size: 4 });
    expect(p1).toMatchObject({ total: HOMES, page: 1, pages: 3 });
    expect(p1.rows).toHaveLength(4);
    const p3 = await listLeases(db, tenantId, { size: 4, page: 3 });
    expect(p3.rows).toHaveLength(2);
    expect(new Set([...p1.rows, ...p3.rows].map((r) => r.id)).size).toBe(6);
    expect((await listLeases(db, tenantId, { q: 'odd' })).total).toBe(HOMES / 2);
    expect((await listLeases(db, tenantId, { q: '100%' })).total).toBe(0);
    expect((await listLeases(db, tenantId, { page: 99, size: 4 })).rows).toEqual([]);
    expect(await leaseChoices(db, tenantId)).toHaveLength(HOMES);
  });

  it('pages, searches and filters payments', async () => {
    const all = await listReceipts(db, tenantId, { size: 5 });
    expect(all.total).toBeGreaterThanOrEqual(HOMES);
    expect(all.rows).toHaveLength(5);
    expect((await listReceipts(db, tenantId, { status: 'pending' })).rows.every((r) => r.status === 'pending')).toBe(true);
    expect((await listReceipts(db, tenantId, { q: 'Tenant3' })).rows.every((r) => r.tenant.includes('Tenant3'))).toBe(true);
  });
});
