/** A tenant sees their own lease and money, and nothing of the owner's or a neighbour's. */
import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { config } from 'dotenv';
import { afterAll, describe, expect, it } from 'vitest';
import { sql } from 'drizzle-orm';
import { customerSchema } from '@rental/core';
import { createCustomer, createDb, schema, setupOrganization } from '@rental/db';
import { createLease, createProperty, setupTrustAccounting } from './setup';
import { postCharge, recordManualReceipt } from './rent';
import { acceptPortalInvite, asPortal, invitePortal, portalFor, tenantOverview } from './portal';

config({ path: resolve(import.meta.dirname, '../../../../../.env'), quiet: true });
const app = createDb(process.env.DATABASE_URL!, { max: 4 });
const owner = createDb(process.env.DATABASE_URL_OWNER!, { max: 1 });
const db = app.db;
const run = randomUUID().slice(0, 8);
const staff = { type: 'user' as const, userId: `ts-${run}` };
const email = (who: string) => `${who}-${run}@example.test`;

afterAll(async () => {
  await app.client.end();
  await owner.client.end();
});

describe('tenant portal', () => {
  it('shows only that tenant their rent, payments and deposit', async () => {
    await owner.db.insert(schema.users).values([
      { id: staff.userId, name: 's', email: email('staff') },
      { id: `terry-${run}`, name: 't', email: email('tenant0') },
    ]);
    const slug = `tp-${run}`;
    const tenantId = (await setupOrganization(db, { userId: staff.userId }, {
      slug, name: 'Tenant portal',
      location: { name: 'Austin', code: 'AUS', address: { line1: '1', city: 'Austin', country: 'US', lat: 30, lng: -97 } },
    })).id;
    const bank = { institution: 'Bank', title: 'T', routingNumber: '111000025', accountNumber: '000123456' };
    await setupTrustAccounting(db, tenantId, staff, { trust: bank, operating: bank });
    const person = async (who: string) =>
      (await createCustomer(db, tenantId, staff, customerSchema.parse({ firstName: who, lastName: 'P', email: email(who), address: { country: 'US' } }))).id;
    const tenants: string[] = [];
    for (const i of [0, 1]) {
      const p = await createProperty(db, tenantId, staff, { code: `H${i}`, name: `Home ${i}`, line1: '1', city: 'Austin', region: 'TX', owners: [{ partyId: await person(`owner${i}`), shareBp: 10_000 }], managementBp: 800, startsOn: '2026-01-01' });
      tenants.push(await person(`tenant${i}`));
      const leaseId = await createLease(db, tenantId, staff, { unitId: p.unitId, tenantPartyId: tenants[i]!, startsOn: '2026-01-01', rentMinor: 100_000, chargePlacementFee: false });
      await postCharge(db, tenantId, staff, { leaseId, code: 'deposit', amountMinor: 50_000, dueOn: '2026-11-01' });
      await postCharge(db, tenantId, staff, { leaseId, code: 'rent', amountMinor: 100_000, dueOn: '2026-11-01' });
      await recordManualReceipt(db, tenantId, staff, { leaseId, amountMinor: 120_000, method: 'check', idempotencyKey: `t${i}-${run}` });
    }

    const invite = await invitePortal(db, tenantId, staff, tenants[0]!, 'tenant');
    expect(await acceptPortalInvite(db, invite.token, `terry-${run}`)).toBe(slug);
    expect(await portalFor(db, `terry-${run}`, slug, 'owner')).toBeNull();
    expect((await portalFor(db, `terry-${run}`, slug, 'tenant'))!.party_id).toBe(tenants[0]);

    const v = await tenantOverview(db, tenantId, tenants[0]!);
    expect(v.leases).toHaveLength(1);
    expect(v.leases[0]).toMatchObject({ property: 'Home 0', owed: '30000', deposit: '50000' });
    expect(v.charges).toHaveLength(2);
    expect(v.payments).toHaveLength(1);

    await asPortal(db, tenantId, 'tenant', tenants[0]!, async (tx) => {
      for (const t of ['public.customers', 'property.management_agreements', 'property.owner_statements', 'property.payout_items', 'platform.journal_lines', 'property.portal_access']) {
        const r = await tx.execute<{ n: number }>(sql.raw(`select count(*)::int as n from ${t}`));
        expect(r[0]!.n, t).toBe(0);
      }
    });
    await expect(asPortal(db, tenantId, 'tenant', tenants[0]!, (tx) => tx.execute(sql`delete from property.charges`))).rejects.toThrow();
  });
});
