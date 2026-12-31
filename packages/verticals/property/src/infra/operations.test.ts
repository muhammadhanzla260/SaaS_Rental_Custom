/** Running the business: owner leads, the deposit check, the compliance calendar and the operating dashboard. */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { sql } from 'drizzle-orm';
import { customerSchema } from '@rental/kernel';
import { schema, setupWorkspace, testDb } from '../testing';
import { withTenant } from '@rental/platform-db';
import { createCustomer } from '@rental/platform';
import { createLease, createProperty, setupTrustAccounting } from './setup';
import { P } from '../domain/settings';
import { setPropertySetting } from './config';
import { postCharge, recordManualReceipt } from './rent';
import { depositCheck, depositState, recordDeposit, setDepositException } from './deposits';
import { listOwnerLeads, markReferralAsked, moveOwnerLead, createOwnerLead, submitOwnerInquiry } from './owner-leads';
import { saveLeadContact } from './onboarding';
import { addComplianceReview, approveComplianceReview, isoWeek, listComplianceReviews, markCorrected, prepareComplianceReview } from './compliance';
import { operatingDashboard } from './dashboard';
import { saveListing, setListingStatus } from './applications';

const app = testDb(process.env.DATABASE_URL!, { max: 4 });
const owner = testDb(process.env.DATABASE_URL_OWNER!, { max: 1 });
const db = app.db;
const run = randomUUID().slice(0, 8);
const actor = { type: 'user' as const, userId: `ops-${run}`, role: 'owner' };
const broker = { type: 'user' as const, userId: `ops-b-${run}`, role: 'admin' };
const slug = `ops-${run}`;
let tenantId = '';
let leaseId = '';
let unitId = '';
let today = '';
const q = <T extends Record<string, unknown>>(query: ReturnType<typeof sql>) => withTenant(db, tenantId, async (tx) => Array.from(await tx.execute<T>(query)));
const daysAgo = async (n: number) => (await q<{ d: string }>(sql`select (current_date - ${n}::int)::text as d`))[0]!.d;

beforeAll(async () => {
  await owner.db.insert(schema.users).values([{ id: actor.userId, name: 'Ops', email: `ops-${run}@example.test` }, { id: broker.userId, name: 'Broker', email: `ops-b-${run}@example.test` }]);
  tenantId = (await setupWorkspace(db, { userId: actor.userId }, {
    slug, name: 'M and G ops', verticals: ['property'],
    location: { name: 'San Antonio', code: 'SAT', address: { line1: '1 Main', city: 'San Antonio', country: 'US', lat: 29.42, lng: -98.49 } },
  } as Parameters<typeof setupWorkspace>[2])).id;
  await owner.db.execute(sql`update public.tenants set verticals = array_append(verticals, 'property') where id = ${tenantId} and not 'property' = any(verticals)`);
  await owner.db.execute(sql`insert into public.memberships (tenant_id, user_id, role, status) values (${tenantId}, ${broker.userId}, 'admin', 'active') on conflict do nothing`);
  const bank = { institution: 'Test Bank', title: 'M and G', routingNumber: '111000025', accountNumber: '000123456' };
  await setupTrustAccounting(db, tenantId, actor, { trust: bank, operating: bank });
  await setPropertySetting(db, tenantId, actor, P.requireOnboardingApproval.key, false);
  const o = (await createCustomer(db, tenantId, actor, customerSchema.parse({ firstName: 'Olive', lastName: 'Owner', email: `olive-${run}@example.test`, address: { country: 'US' } }))).id;
  const t = (await createCustomer(db, tenantId, actor, customerSchema.parse({ firstName: 'Terry', lastName: 'Tenant', email: `terry-${run}@example.test`, address: { country: 'US' } }))).id;
  const p = await createProperty(db, tenantId, actor, { code: `O${run.slice(0, 4)}`, name: 'Elm', line1: '1 Elm', city: 'San Antonio', region: 'TX', owners: [{ partyId: o, shareBp: 10_000 }], managementBp: 800, startsOn: '2026-01-01' });
  unitId = p.unitId;
  leaseId = await createLease(db, tenantId, actor, { unitId: p.unitId, tenantPartyId: t, startsOn: '2026-01-01', rentMinor: 180_000, chargePlacementFee: false });
  today = await daysAgo(0);
});

afterAll(async () => {
  await app.client.end();
  await owner.client.end();
});

describe('owner leads', () => {
  it('takes a website inquiry, moves forward only, and signing makes the owner record', async () => {
    await expect(submitOwnerInquiry(db, slug, { name: 'Pat Investor' })).rejects.toThrow(/email or a phone/);
    expect(await submitOwnerInquiry(db, 'no-such-workspace-x', { name: 'Pat', email: 'p@example.test' })).toBeNull();
    const id = (await submitOwnerInquiry(db, slug, { name: 'Pat Investor', email: `pat-${run}@example.test`, propertyAddress: '9 Oak St', homes: 2 }))!;
    const lost = await createOwnerLead(db, tenantId, actor, { name: 'Lou Lost', phone: '210-555-0102', source: 'agent', referredBy: 'Sam Agent' });
    await moveOwnerLead(db, tenantId, actor, id, { stage: 'proposal', rentEstimateMinor: 175_000 });
    await expect(moveOwnerLead(db, tenantId, actor, id, { stage: 'inquiry' })).rejects.toThrow(/forward only/);
    await expect(moveOwnerLead(db, tenantId, actor, lost, { stage: 'lost' })).rejects.toThrow(/why/);
    await moveOwnerLead(db, tenantId, actor, lost, { stage: 'lost', lostReason: 'Fee too high' });
    // A website inquiry does not say residential or commercial: the team chooses before the home is put on the books.
    await expect(moveOwnerLead(db, tenantId, actor, id, { stage: 'signed' })).rejects.toThrow(/9 Oak St is residential or commercial/);
    await saveLeadContact(db, tenantId, actor, id, { name: 'Pat Investor', email: `pat-${run}@example.test`, propertyAddress: '9 Oak St', setup: { use: 'residential' } });
    await moveOwnerLead(db, tenantId, actor, id, { stage: 'signed' });
    await expect(moveOwnerLead(db, tenantId, actor, id, { stage: 'lost', lostReason: 'x x x' })).rejects.toThrow(/already signed/);
    const list = await listOwnerLeads(db, tenantId);
    const pat = list.find((l) => l.id === id)!;
    expect(pat).toMatchObject({ stage: 'signed', source: 'website', homes: 2, rentEstimate: '175000', referralDue: false });
    expect(pat.consultationAt).toBeTruthy();
    expect(pat.proposalAt).toBeTruthy();
    const [role] = await q<{ n: number }>(sql`select count(*)::int as n from platform.party_roles where party_id = ${pat.ownerPartyId} and role = 'owner'`);
    expect(role!.n).toBe(1);
    // Signing also put the home on the books, owned by that person, at the workspace's default terms.
    const [home] = await q<{ line1: string; code: string; owned: number; bp: number; reserve: string }>(sql`
      select p.line1, p.code, (select count(*)::int from property.ownership_shares s where s.owner_party_id = ${pat.ownerPartyId}) as owned,
        a.management_bp as bp, a.reserve_target_minor::text as reserve
      from property.properties p join property.management_agreements a on a.property_id = p.id where p.line1 = '9 Oak St'`);
    expect(home).toMatchObject({ line1: '9 Oak St', owned: 1, bp: 800, reserve: '50000' });
    await markReferralAsked(db, tenantId, actor, id);
    await expect(markReferralAsked(db, tenantId, actor, id)).rejects.toThrow(/Nothing/);
    const d = await operatingDashboard(db, tenantId);
    expect(d.ownerConversion.month).toEqual({ n: 1, of: 2 });
    expect(d.ownerConversion.trailing12).toEqual({ n: 1, of: 2 });
  });
});

describe('deposit check', () => {
  it('works out the deadline in working days', () => {
    expect(depositState('2026-12-04', null, null, 2, '2026-12-08')).toEqual({ deadline: '2026-12-08', state: 'waiting' });
    expect(depositState('2026-12-04', null, null, 2, '2026-12-09').state).toBe('overdue');
    expect(depositState('2026-12-04', '2026-12-09', null, 2, '2026-12-10').state).toBe('late');
    expect(depositState('2026-12-04', '2026-12-08', null, 2, '2026-12-10').state).toBe('on_time');
    expect(depositState('2026-12-04', null, 'Owner agreed weekly deposits in writing', 2, '2026-12-20').state).toBe('exception');
  });

  it('flags payments not deposited in time and records deposits and written exceptions', async () => {
    await postCharge(db, tenantId, actor, { leaseId, code: 'rent', amountMinor: 180_000, dueOn: today });
    const old = await recordManualReceipt(db, tenantId, actor, { leaseId, amountMinor: 50_000, method: 'check', idempotencyKey: `old-${run}`, receivedOn: await daysAgo(10) });
    const fresh = await recordManualReceipt(db, tenantId, actor, { leaseId, amountMinor: 50_000, method: 'money_order', idempotencyKey: `new-${run}` });
    const agreed = await recordManualReceipt(db, tenantId, actor, { leaseId, amountMinor: 30_000, method: 'check', idempotencyKey: `agr-${run}`, receivedOn: await daysAgo(9) });
    const wire = await recordManualReceipt(db, tenantId, actor, { leaseId, amountMinor: 50_000, method: 'transfer_in', idempotencyKey: `wire-${run}` });
    let c = await depositCheck(db, tenantId);
    const state = (id: string) => c.rows.find((r) => r.id === id)!.state;
    expect([state(old), state(fresh), state(agreed), state(wire)]).toEqual(['overdue', 'waiting', 'overdue', 'on_time']);
    await expect(setDepositException(db, tenantId, actor, agreed, 'ok')).rejects.toThrow(/agreed in writing/);
    await setDepositException(db, tenantId, actor, agreed, 'Owner agreed in writing to weekly deposits (agreement section 4)');
    await expect(recordDeposit(db, tenantId, actor, { receiptIds: [old], depositedOn: await daysAgo(11) })).rejects.toThrow(/before it was received/);
    await expect(recordDeposit(db, tenantId, actor, { receiptIds: [old, wire], depositedOn: today })).rejects.toThrow(/already has a deposit date/);
    expect(await recordDeposit(db, tenantId, actor, { receiptIds: [old, fresh], depositedOn: today, note: 'Deposit slip 1042' })).toBe(2);
    c = await depositCheck(db, tenantId);
    expect([state(old), state(fresh), state(agreed)]).toEqual(['late', 'on_time', 'exception']);
    expect(c.overdue).toBe(0);
    expect(c.late).toBe(1);
  });
});

describe('compliance calendar', () => {
  it('knows ISO weeks', () => {
    expect(isoWeek('2026-12-06')).toEqual({ key: '2026-W49', ends: '2026-12-06' });
    expect(isoWeek('2027-01-01')).toEqual({ key: '2026-W53', ends: '2027-01-03' });
    expect(isoWeek('2024-12-30').key).toBe('2025-W01');
  });

  it('makes recurring and event reviews; one person prepares, another approves; approved is fixed', async () => {
    const listing = await saveListing(db, tenantId, actor, { unitId, headline: 'Elm home', rentMinor: 180_000, applicationFeeMinor: 0 });
    await setListingStatus(db, tenantId, actor, listing, 'published');
    await setListingStatus(db, tenantId, actor, listing, 'draft');
    await setListingStatus(db, tenantId, actor, listing, 'published');
    const { reviews, live } = await listComplianceReviews(db, tenantId);
    expect(reviews.filter((r) => ['weekly', 'monthly', 'quarterly'].includes(r.kind))).toHaveLength(3);
    expect(reviews.filter((r) => r.kind === 'before_marketing')).toHaveLength(1);
    expect(live.pastDue).toBeGreaterThanOrEqual(0);
    const weekly = reviews.find((r) => r.kind === 'weekly')!;
    await expect(approveComplianceReview(db, tenantId, broker, weekly.id)).rejects.toThrow(/prepared first/);
    await expect(prepareComplianceReview(db, tenantId, actor, weekly.id, { done: [0, 1] })).rejects.toThrow(/say why/);
    await prepareComplianceReview(db, tenantId, actor, weekly.id, { done: [0, 1, 2, 3, 4, 5], findings: 'One late deposit (check from 10 days ago).', correctiveAction: 'Deposit checks the day they arrive.', correctiveDueOn: today });
    await expect(approveComplianceReview(db, tenantId, actor, weekly.id)).rejects.toThrow(/different person/);
    await approveComplianceReview(db, tenantId, broker, weekly.id);
    await expect(prepareComplianceReview(db, tenantId, actor, weekly.id, { done: [] , findings: 'x' })).rejects.toThrow(/already approved/);
    await expect(q(sql`update property.compliance_reviews set findings = 'changed' where id = ${weekly.id}`)).rejects.toThrow();
    await markCorrected(db, tenantId, actor, weekly.id, today);
    await expect(markCorrected(db, tenantId, actor, weekly.id, today)).rejects.toThrow(/Nothing/);
    const lic = await addComplianceReview(db, tenantId, actor, { kind: 'renewal', title: 'Broker license 0607232 renewal', dueOn: today });
    const after = await listComplianceReviews(db, tenantId);
    expect(after.reviews.find((r) => r.id === lic)!.checklist.length).toBeGreaterThan(0);
    expect(after.reviews.find((r) => r.id === weekly.id)).toMatchObject({ status: 'approved', correctedOn: today, approverName: 'Broker', preparerName: 'Ops' });
  });
});

describe('operating dashboard', () => {
  it('counts homes, occupied days and rent collected against due', async () => {
    const d = await operatingDashboard(db, tenantId);
    // The leased home, plus the empty one the signed owner lead (9 Oak St) added.
    expect(d.homes).toBe(2);
    expect(d.occupiedHomeDays.occupied).toBe(d.days);
    expect(d.occupiedHomeDays.available).toBe(d.days * 2);
    expect(d.rent.due).toBe(180_000);
    expect(d.rent.collected).toBe(180_000);
    expect(d.statements.issued).toBe(0);
    expect(d.contribution.servicingCost).toBe(2400);
    await expect(operatingDashboard(db, tenantId, '2026-13')).rejects.toThrow();
  });
});
