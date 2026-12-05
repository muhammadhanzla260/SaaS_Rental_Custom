import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { config } from 'dotenv';
import { afterAll, describe, expect, it } from 'vitest';
import { sql } from 'drizzle-orm';
import { customerSchema, PROPERTY_MESSAGE_TYPES } from '@rental/core';
import { createCustomer, createDb, schema, setupOrganization, withTenant } from '@rental/db';
import { P, REQUIRED_NOTICES } from '../domain/settings';
import { setPropertySetting } from './config';
import { offerRenewal } from './leasing';
import { queueScheduledNotices } from './notices';
import { preparePayoutBatch } from './payouts';
import { postCharge, recordManualReceipt, returnReceipt } from './rent';
import { createLease, createProperty, setupTrustAccounting } from './setup';

config({ path: resolve(import.meta.dirname, '../../../../../.env'), quiet: true });
const app = createDb(process.env.DATABASE_URL!, { max: 4 });
const owner = createDb(process.env.DATABASE_URL_OWNER!, { max: 1 });
const db = app.db;
const run = randomUUID().slice(0, 8);
const jordan = { type: 'user' as const, userId: `nj-${run}`, role: 'owner' };
const alex = { type: 'user' as const, userId: `na-${run}`, role: 'admin' };
const day = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);

afterAll(async () => {
  await app.client.end();
  await owner.client.end();
});

async function workspace() {
  for (const u of [jordan, alex]) await owner.db.insert(schema.users).values({ id: u.userId, name: u.userId, email: `${u.userId}@example.test` }).onConflictDoNothing();
  const tenantId = (await setupOrganization(db, { userId: jordan.userId }, {
    slug: `nt-${randomUUID().slice(0, 8)}`, name: 'Notices',
    location: { name: 'Austin', code: 'AUS', address: { line1: '1', city: 'Austin', country: 'US', lat: 30, lng: -97 } },
  })).id;
  await owner.db.insert(schema.memberships).values({ tenantId, userId: alex.userId, role: 'admin' });
  const bank = { institution: 'Bank', title: 'T', routingNumber: '111000025', accountNumber: '000123456' };
  await setupTrustAccounting(db, tenantId, jordan, { trust: bank, operating: bank });
  const person = async (who: string, email = true) =>
    (await createCustomer(db, tenantId, jordan, customerSchema.parse({ firstName: who, lastName: 'P', email: email ? `${who}-${randomUUID().slice(0, 6)}@example.test` : undefined, address: { country: 'US' } }))).id;
  const ownerParty = await person('olive');
  const p = await createProperty(db, tenantId, jordan, { code: 'H', name: 'Elm House', line1: '1', city: 'Austin', region: 'TX', owners: [{ partyId: ownerParty, shareBp: 10_000 }], managementBp: 800, startsOn: '2020-01-01' });
  const tenantParty = await person('terry');
  const leaseId = await createLease(db, tenantId, jordan, { unitId: p.unitId, tenantPartyId: tenantParty, startsOn: '2025-01-01', rentMinor: 180_000, termEndsOn: day(30), chargePlacementFee: false });
  const messages = () => withTenant(db, tenantId, async (tx) => Array.from(await tx.execute<{ type: string; channel: string; to_address: string | null; status: string; meta: { fields?: Record<string, string> } }>(
    sql`select type, channel, to_address, status, meta from messages where type like 'prop_%' order by created_at, id`)));
  return { tenantId, leaseId, propertyId: p.propertyId, messages };
}

describe('notices', () => {
  it('tells the tenant about a payment and a bounce, once each, with the facts filled in', async () => {
    const w = await workspace();
    await postCharge(db, w.tenantId, jordan, { leaseId: w.leaseId, code: 'rent', amountMinor: 180_000, dueOn: day(-1) });
    const receipt = await recordManualReceipt(db, w.tenantId, jordan, { leaseId: w.leaseId, amountMinor: 100_000, method: 'check', idempotencyKey: `n1-${run}` });
    await recordManualReceipt(db, w.tenantId, jordan, { leaseId: w.leaseId, amountMinor: 100_000, method: 'check', idempotencyKey: `n1-${run}` });
    let m = await w.messages();
    expect(m).toHaveLength(1);
    expect(m[0]).toMatchObject({ type: 'prop_payment_received', channel: 'email', status: 'queued' });
    expect(m[0]!.to_address).toMatch(/^terry-/);
    expect(m[0]!.meta.fields).toMatchObject({ 'payment.amount': '$1,000.00', 'balance.due': '$800.00', 'property.name': 'Elm House', 'customer.first_name': 'terry' });
    expect(m[0]!.meta.fields!.portal_link).toMatch(/\/tenant\/nt-/);
    await returnReceipt(db, w.tenantId, jordan, receipt, 'R01');
    m = await w.messages();
    expect(m.map((x) => x.type)).toEqual(['prop_payment_received', 'prop_payment_returned']);
    expect(m[1]!.meta.fields).toMatchObject({ 'balance.due': '$1,830.00', reason: 'code R01' });
  });

  it('asks the other approver, not the preparer, and sends nothing for a notice that is switched off', async () => {
    const w = await workspace();
    await setPropertySetting(db, w.tenantId, jordan, P.payoutMethod.key, 'check');
    await postCharge(db, w.tenantId, jordan, { leaseId: w.leaseId, code: 'rent', amountMinor: 180_000, dueOn: day(-1) });
    await setPropertySetting(db, w.tenantId, jordan, P.noticesOff.key, PROPERTY_MESSAGE_TYPES.filter((t) => t !== 'prop_approval_needed' && t !== 'prop_deadline' && !(REQUIRED_NOTICES as readonly string[]).includes(t)));
    await recordManualReceipt(db, w.tenantId, jordan, { leaseId: w.leaseId, amountMinor: 180_000, method: 'transfer_in', idempotencyKey: `n2-${run}` });
    expect(await w.messages()).toHaveLength(0);
    await preparePayoutBatch(db, w.tenantId, jordan);
    const m = await w.messages();
    expect(m).toHaveLength(1);
    expect(m[0]).toMatchObject({ type: 'prop_approval_needed', to_address: `${alex.userId}@example.test` });
    expect(m[0]!.meta.fields!['alert.what']).toBe('An owner payout of $1,656.00 to 1 owner');
  });

  it('reminds before rent is due, warns when it is late, alerts about a lease ending, and never twice', async () => {
    const w = await workspace();
    await postCharge(db, w.tenantId, jordan, { leaseId: w.leaseId, code: 'rent', amountMinor: 180_000, dueOn: day(2) });
    await postCharge(db, w.tenantId, jordan, { leaseId: w.leaseId, code: 'rent', amountMinor: 180_000, dueOn: day(-10) });
    const first = await queueScheduledNotices(db, w.tenantId);
    expect(await queueScheduledNotices(db, w.tenantId)).toBe(0);
    const types = (await w.messages()).map((x) => x.type).sort();
    // A reminder for the bill due in 2 days, a late notice for the one 10 days ago, and the ending lease to both approvers.
    expect(types).toEqual(['prop_deadline', 'prop_deadline', 'prop_rent_due', 'prop_rent_late']);
    expect(first).toBe(4);
    await offerRenewal(db, w.tenantId, jordan, { leaseId: w.leaseId, rentMinor: 190_000, endsOn: day(400) });
    const offer = (await w.messages()).find((x) => x.type === 'prop_renewal_offer')!;
    expect(offer.meta.fields).toMatchObject({ 'renewal.rent': '$1,900.00' });
  });

  it('logs a skipped notice when the person has no email', async () => {
    const w = await workspace();
    const noMail = (await createCustomer(db, w.tenantId, jordan, customerSchema.parse({ firstName: 'Nomail', lastName: 'P', phone: '+12105550199', address: { country: 'US' } }))).id;
    await withTenant(db, w.tenantId, (tx) => tx.execute(sql`update property.leases set tenant_party_id = ${noMail} where id = ${w.leaseId}`));
    await postCharge(db, w.tenantId, jordan, { leaseId: w.leaseId, code: 'rent', amountMinor: 1_000, dueOn: day(-1) });
    await recordManualReceipt(db, w.tenantId, jordan, { leaseId: w.leaseId, amountMinor: 1_000, method: 'transfer_in', idempotencyKey: `n4-${run}` });
    expect(await w.messages()).toMatchObject([{ type: 'prop_payment_received', status: 'skipped', to_address: null }]);
  });
});
