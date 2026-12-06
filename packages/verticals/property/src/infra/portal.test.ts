/** An owner sees their own money, nobody else's, and can change nothing. */
import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { config } from 'dotenv';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { sql } from 'drizzle-orm';
import { customerSchema } from '@rental/core';
import { createCustomer, createDb, schema, setupOrganization } from '@rental/db';
import { createLease, createProperty, setupTrustAccounting } from './setup';
import { postCharge, recordManualReceipt } from './rent';
import { acceptPortalInvite, asPortal, findPortalInvite, invitePortal, ownerOverview, portalFor, portalsOf, removePortalAccess } from './portal';

config({ path: resolve(import.meta.dirname, '../../../../../.env'), quiet: true });
const app = createDb(process.env.DATABASE_URL!, { max: 4 });
const owner = createDb(process.env.DATABASE_URL_OWNER!, { max: 1 });
const db = app.db;
const run = randomUUID().slice(0, 8);
const staff = { type: 'user' as const, userId: `ps-${run}` };
const slug = `portal-${run}`;
const email = (who: string) => `${who}-${run}@example.test`;
let tenantId = '';
const homes: { partyId: string; propertyId: string }[] = [];

beforeAll(async () => {
  await owner.db.insert(schema.users).values([
    { id: staff.userId, name: 's', email: email('staff') },
    { id: `olive-${run}`, name: 'o', email: email('owner0') },
  ]);
  tenantId = (await setupOrganization(db, { userId: staff.userId }, {
    slug, name: 'Portal test',
    location: { name: 'Austin', code: 'AUS', address: { line1: '1', city: 'Austin', country: 'US', lat: 30, lng: -97 } },
  })).id;
  const bank = { institution: 'Bank', title: 'T', routingNumber: '111000025', accountNumber: '000123456' };
  await setupTrustAccounting(db, tenantId, staff, { trust: bank, operating: bank });
  const person = async (who: string) =>
    (await createCustomer(db, tenantId, staff, customerSchema.parse({ firstName: who, lastName: 'P', email: email(who), address: { country: 'US' } }))).id;
  for (const i of [0, 1]) {
    const partyId = await person(`owner${i}`);
    const p = await createProperty(db, tenantId, staff, { code: `H${i}`, name: `Home ${i}`, line1: '1', city: 'Austin', region: 'TX', owners: [{ partyId, shareBp: 10_000 }], managementBp: 800, startsOn: '2026-01-01' });
    const leaseId = await createLease(db, tenantId, staff, { unitId: p.unitId, tenantPartyId: await person(`tenant${i}`), startsOn: '2026-01-01', rentMinor: 100_000 * (i + 1), chargePlacementFee: false });
    await postCharge(db, tenantId, staff, { leaseId, code: 'rent', amountMinor: 100_000 * (i + 1), dueOn: '2026-11-01' });
    await recordManualReceipt(db, tenantId, staff, { leaseId, amountMinor: 100_000 * (i + 1), method: 'check', idempotencyKey: `p${i}-${run}` });
    homes.push({ partyId, propertyId: p.propertyId });
  }
});

afterAll(async () => {
  await app.client.end();
  await owner.client.end();
});

describe('owner portal', () => {
  it('opens only for the invited email, once, until removed', async () => {
    const invite = await invitePortal(db, tenantId, staff, homes[0]!.partyId, 'owner');
    expect((await findPortalInvite(db, invite.token))!.state).toBe('open');
    expect(await acceptPortalInvite(db, invite.token, staff.userId)).toBeNull();
    expect(await portalFor(db, `olive-${run}`, slug, 'owner')).toBeNull();
    expect(await acceptPortalInvite(db, invite.token, `olive-${run}`)).toBe(slug);
    expect(await acceptPortalInvite(db, invite.token, `olive-${run}`)).toBeNull();
    expect((await portalFor(db, `olive-${run}`, slug, 'owner'))!.party_id).toBe(homes[0]!.partyId);
    // Where they land after signing in (QA DR-13).
    expect(await portalsOf(db, `olive-${run}`)).toEqual([{ slug, kind: 'owner', business: expect.any(String) }]);
    await removePortalAccess(db, tenantId, staff, homes[0]!.partyId, 'owner');
    expect(await portalFor(db, `olive-${run}`, slug, 'owner')).toBeNull();
  });

  it('shows each owner only their own homes and money', async () => {
    for (const [i, h] of homes.entries()) {
      const v = await ownerOverview(db, tenantId, h.partyId);
      expect(v.properties.map((p) => p.name)).toEqual([`Home ${i}`]);
      expect(v.properties[0]).toMatchObject({ balance: String(92_000 * (i + 1)), clearing: String(92_000 * (i + 1)) });
    }
  });

  it('hides tenants, bank details and the journal, and refuses every write', async () => {
    await asPortal(db, tenantId, 'owner', homes[0]!.partyId, async (tx) => {
      for (const t of ['public.customers', 'property.leases', 'property.receipts', 'platform.journal_lines', 'platform.bank_accounts', 'platform.party_bank_accounts', 'property.portal_access']) {
        const r = await tx.execute<{ n: number }>(sql.raw(`select count(*)::int as n from ${t === 'platform.party_bank_accounts' ? `(select id from ${t}) x` : t}`));
        expect(r[0]!.n, t).toBe(0);
      }
    });
    await expect(asPortal(db, tenantId, 'owner', homes[0]!.partyId, (tx) => tx.execute(sql`update property.properties set name = 'mine'`))).rejects.toThrow();
  });
});
