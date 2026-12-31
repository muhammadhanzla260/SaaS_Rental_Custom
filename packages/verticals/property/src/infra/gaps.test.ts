/**
 * The business-plan rehearsals the software must support end to end (M&G plan page 11), plus the
 * onboarding, turnover, repair-service and brokerage-record rules added to close the plan's gaps.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { sql } from 'drizzle-orm';
import { customerSchema } from '@rental/kernel';
import { schema, setupWorkspace, testDb } from '../testing';
import { withTenant } from '@rental/platform-db';
import { createCustomer } from '@rental/platform';
import { P } from '../domain/settings';
import { ofxToCsv } from '../domain/bank-csv';
import { setPropertySetting } from './config';
import { uploadDocument, removeDocument } from './documents';
import { compareInspections, finalizeInspection, getInspection, saveInspection, startInspection } from './inspections';
import { completeWorkOrder, createWorkOrder } from './maintenance';
import { listMoveOuts, prepareDisposition, recordKeysAndPossession, recordMoveOut } from './moveout';
import { addRentComp, approveChecklist, getChecklist, issueProposal, leadFile, marketingBlockTx, recommendRent, recordLeadIabs, saveLeadDetails, startOwnerOnboarding, tickChecklistItem } from './onboarding';
import { createOwnerLead, moveOwnerLead } from './owner-leads';
import {
  addAccommodationRequest, closeComplaint, decideAccommodation, listAccommodations, listDisputes, logComplaint, logDisposal, openDispute, placeLegalHold, recordDeadlines,
  releaseLegalHold, resolveDispute, respondComplaint, saveLicense,
} from './records';
import { acknowledgeWorkOrder, addOnCallShift, escalateRepairs, recordTenantConfirmation, repairOps, repairQueue, setBackupVendor, tenantConfirmRepair } from './repair-ops';
import { tenantRequestRepair } from './requests';
import { createLease, createProperty, setupTrustAccounting } from './setup';
import { saveVendor } from './vendors';

const app = testDb(process.env.DATABASE_URL!, { max: 4 });
const owner = testDb(process.env.DATABASE_URL_OWNER!, { max: 1 });
const db = app.db;
const run = randomUUID().slice(0, 8);
const actor = { type: 'user' as const, userId: `gap-a-${run}`, role: 'owner' };
const broker = { type: 'user' as const, userId: `gap-b-${run}`, role: 'admin' };
let tenantId = '';
let propertyId = '';
let unitId = '';
let leaseId = '';
let ownerParty = '';
let tenantParty = '';
const q = <T extends Record<string, unknown>>(query: ReturnType<typeof sql>) => withTenant(db, tenantId, async (tx) => Array.from(await tx.execute<T>(query)));
const daysAgo = async (n: number) => (await q<{ d: string }>(sql`select (current_date - ${n}::int)::text as d`))[0]!.d;
const pdf = (name: string) => ({ filename: name, mime: 'application/pdf', bytes: Buffer.from(`%PDF-1.4\n% ${name}\n%%EOF\n`) });
const person = async (first: string, last: string) => (await createCustomer(db, tenantId, actor, customerSchema.parse({ firstName: first, lastName: last, email: `${first.toLowerCase()}-${run}@example.test`, address: { country: 'US' } }))).id;
const fillInspection = async (id: string, condition: 'good' | 'damaged' = 'good', worse?: string) => {
  const i = (await getInspection(db, tenantId, id))!;
  await saveInspection(db, tenantId, actor, id, {
    areas: i.areas.map((a) => ({ area: a.area, condition: a.area === worse ? 'damaged' as const : condition, note: a.area === worse ? 'Hole in the wall' : null })),
    safety: i.safety.map((s) => ({ item: s.item, ok: true, note: null })), meters: { electric: '10432' }, keys: 2,
  });
  await finalizeInspection(db, tenantId, actor, id);
};

beforeAll(async () => {
  await owner.db.insert(schema.users).values([{ id: actor.userId, name: 'Gap Ops', email: `gap-a-${run}@example.test` }, { id: broker.userId, name: 'Gap Broker', email: `gap-b-${run}@example.test` }]);
  tenantId = (await setupWorkspace(db, { userId: actor.userId }, {
    slug: `gaps-${run}`, name: 'Gaps test', verticals: ['property'],
    location: { name: 'San Antonio', code: 'SAT', address: { line1: '1 Main', city: 'San Antonio', country: 'US', lat: 29.42, lng: -98.49 } },
  } as Parameters<typeof setupWorkspace>[2])).id;
  await owner.db.execute(sql`update public.tenants set verticals = array_append(verticals, 'property') where id = ${tenantId} and not 'property' = any(verticals)`);
  await owner.db.execute(sql`insert into public.memberships (tenant_id, user_id, role, status) values (${tenantId}, ${broker.userId}, 'admin', 'active') on conflict do nothing`);
  const bank = { institution: 'Test Bank', title: 'Gaps', routingNumber: '111000025', accountNumber: '000123456' };
  await setupTrustAccounting(db, tenantId, actor, { trust: bank, operating: bank });
  ownerParty = await person('Olive', 'Owner');
  tenantParty = await person('Terry', 'Tenant');
  const p = await createProperty(db, tenantId, actor, { code: `G${run.slice(0, 4)}`, name: 'Elm', line1: '1 Elm', city: 'San Antonio', region: 'TX', owners: [{ partyId: ownerParty, shareBp: 10_000 }], managementBp: 800, startsOn: '2026-01-01' });
  propertyId = p.propertyId; unitId = p.unitId;
  leaseId = await createLease(db, tenantId, actor, { unitId, tenantPartyId: tenantParty, startsOn: '2026-01-01', rentMinor: 180_000, chargePlacementFee: false });
}, 120_000);

afterAll(async () => {
  await app.client.end();
  await owner.client.end();
});

describe('owner onboarding', () => {
  it('recommends rent from comparable homes', () => {
    expect(recommendRent([], 1500)).toBeNull();
    const comps = [{ rent: 180_000, sqft: 1500, status: 'leased' }, { rent: 200_000, sqft: 1600, status: 'leased' }, { rent: 150_000, sqft: 1400, status: 'leased' }];
    expect(recommendRent(comps, 1500)).toMatchObject({ rentMinor: 180_000, comps: 3 });
    expect(recommendRent(comps, null)).toMatchObject({ rentMinor: 180_000, lowMinor: 150_000, highMinor: 200_000 });
  });

  it('takes a lead through comps, proposal and IABS, then a second person approves the property for marketing', async () => {
    const lead = await createOwnerLead(db, tenantId, actor, { name: 'Olive Owner', email: `olive-${run}@example.test`, propertyAddress: '1 Elm', setup: { use: 'residential' } });
    await saveLeadDetails(db, tenantId, actor, lead, { beds: 3, baths: 2, sqft: 1500, makeReadyMinor: 85_000, makeReadyDays: 10 });
    await addRentComp(db, tenantId, actor, lead, { address: '3 Elm', sqft: 1500, rentMinor: 180_000 });
    await addRentComp(db, tenantId, actor, lead, { address: '5 Elm', sqft: 1600, rentMinor: 200_000 });
    expect((await leadFile(db, tenantId, lead))!.recommendedRent).toBe('185000');
    const file = await issueProposal(db, tenantId, actor, lead, { sentVia: 'email' });
    const [f] = await q<{ head: string }>(sql`select convert_from(substring(content from 1 for 8), 'LATIN1') as head from public.files where id = ${file}`);
    expect(f!.head).toBe('%PDF-1.4');
    const l = (await leadFile(db, tenantId, lead))!;
    expect(l.stage).toBe('proposal');
    expect(l.proposal!.fees.map(([k]) => k)).toContain('Management fee');
    await recordLeadIabs(db, tenantId, actor, lead, 'email');
    await moveOwnerLead(db, tenantId, actor, lead, { stage: 'signed' });

    expect(await withTenant(db, tenantId, (tx) => marketingBlockTx(tx, unitId))).toMatch(/not approved for marketing/);
    const id = await startOwnerOnboarding(db, tenantId, actor, propertyId);
    let c = await getChecklist(db, tenantId, id);
    expect(c.items.filter((i) => i.auto && i.done).map((i) => i.key).sort()).toEqual(['agreement', 'comps', 'iabs', 'proposal', 'reserve']);
    await expect(tickChecklistItem(db, tenantId, actor, id, { key: 'authority', done: true })).rejects.toThrow(/Attach/);
    const deed = await uploadDocument(db, tenantId, actor, { subjectType: 'property', subjectId: propertyId, kind: 'agreement', title: 'Deed' }, pdf('deed.pdf'));
    await tickChecklistItem(db, tenantId, actor, id, { key: 'authority', done: true, documentId: deed, note: 'Bexar County deed, owner signs herself' });
    await expect(tickChecklistItem(db, tenantId, actor, id, { key: 'consultation', done: false, na: true })).rejects.toThrow(/always needed/);
    for (const key of ['consultation', 'make_ready', 'utilities']) await tickChecklistItem(db, tenantId, actor, id, { key, done: true });
    await tickChecklistItem(db, tenantId, actor, id, { key: 'insurance', done: true, na: true, note: 'Owner sends it next week' });
    await tickChecklistItem(db, tenantId, actor, id, { key: 'existing_tenant', done: true, na: true, note: 'Vacant home' });
    await expect(approveChecklist(db, tenantId, broker, id)).rejects.toThrow(/inspected/);
    const insp = await startInspection(db, tenantId, actor, { propertyId, unitId, kind: 'onboarding' });
    await expect(finalizeInspection(db, tenantId, actor, insp)).rejects.toThrow(/condition/);
    await fillInspection(insp);
    c = await getChecklist(db, tenantId, id);
    expect(c.ready).toBe(true);
    await expect(approveChecklist(db, tenantId, actor, id)).rejects.toThrow(/different person/);
    await approveChecklist(db, tenantId, broker, id);
    await expect(tickChecklistItem(db, tenantId, actor, id, { key: 'utilities', done: false })).rejects.toThrow(/approved/);
    expect(await withTenant(db, tenantId, (tx) => marketingBlockTx(tx, unitId))).toBeNull();
  });
});

describe('rehearsal: after-hours water leak (repairs as a service)', () => {
  it('alerts the person on call, escalates when nobody acknowledges, and reopens when the tenant says it is not fixed', async () => {
    await setPropertySetting(db, tenantId, actor, P.businessHours.key, { start: 0, end: 1 });
    await addOnCallShift(db, tenantId, actor, { userId: broker.userId, startsOn: await daysAgo(1), endsOn: await daysAgo(-1), phone: '210-555-0100' });
    const wo = await tenantRequestRepair(db, tenantId, tenantParty, { title: 'Water leaking under the kitchen sink', urgent: true, permissionToEnter: true }, [{ bytes: Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1]), mime: 'image/jpeg', filename: 'photo.jpg' }]);
    const woId = typeof wo === 'string' ? wo : (wo as { id: string }).id;
    let ops = (await repairOps(db, tenantId, woId))!;
    expect(ops).toMatchObject({ afterHours: true, acknowledgedAt: null });
    const [alert] = await q<{ to: string }>(sql`select to_address as to from public.messages where idempotency_key like ${`prop:oncall:${woId}:%`}`);
    expect(alert!.to).toBe(`gap-b-${run}@example.test`);
    expect((await repairQueue(db, tenantId)).unacknowledged.map((w) => w.id)).toContain(woId);
    await owner.db.execute(sql`update property.work_orders set ack_due_at = now() - interval '1 minute' where id = ${woId}`);
    expect(await escalateRepairs(db, tenantId)).toBeGreaterThan(0);
    expect(await escalateRepairs(db, tenantId)).toBe(0);
    await acknowledgeWorkOrder(db, tenantId, actor, woId);
    await expect(acknowledgeWorkOrder(db, tenantId, actor, woId)).rejects.toThrow(/already/);
    const plumber = await person('Vince', 'Plumber');
    const backup = await person('Bea', 'Backup');
    for (const v of [plumber, backup]) await saveVendor(db, tenantId, actor, { partyId: v, trade: 'Plumbing', insuranceExpiresOn: await daysAgo(-200), w9Status: 'received' });
    await setBackupVendor(db, tenantId, actor, woId, backup);
    expect((await repairOps(db, tenantId, woId))!.backupVendor).toBe('Bea Backup');
    await completeWorkOrder(db, tenantId, actor, woId, 'Replaced the supply line', { noPhotoReason: 'Told by phone' });
    await expect(tenantConfirmRepair(db, tenantId, tenantParty, woId, { fixed: false })).rejects.toThrow(/still wrong/);
    await tenantConfirmRepair(db, tenantId, tenantParty, woId, { fixed: false, feedback: 'Still dripping at night' });
    ops = (await repairOps(db, tenantId, woId))!;
    expect(ops).toMatchObject({ reopenedCount: 1, tenantConfirmation: 'not_fixed' });
    await completeWorkOrder(db, tenantId, actor, woId, 'Tightened the trap', { noPhotoReason: 'Told by phone' });
    await recordTenantConfirmation(db, tenantId, broker, woId, { fixed: true, feedback: 'Called the tenant' });
    expect((await repairOps(db, tenantId, woId))!.tenantConfirmation).toBe('fixed');
    // A job the office enters is acknowledged at once.
    const staffJob = await createWorkOrder(db, tenantId, actor, { propertyId, title: 'Replace air filter' });
    expect((await repairOps(db, tenantId, staffJob.id))!.acknowledgedAt).not.toBeNull();
  });
});

describe('rehearsal: move-out with a partial deposit refund (turnover)', () => {
  it('needs keys and possession, evidence for damage, and an approved turnover before re-listing', async () => {
    const mi = await startInspection(db, tenantId, actor, { leaseId, kind: 'move_in' });
    await fillInspection(mi);
    await recordMoveOut(db, tenantId, actor, { leaseId, surrenderedOn: await daysAgo(1), forwardingAddress: '9 New St, San Antonio' });
    expect(await withTenant(db, tenantId, (tx) => marketingBlockTx(tx, unitId))).toMatch(/turnover/);
    const mo = await startInspection(db, tenantId, actor, { leaseId, kind: 'move_out' });
    await fillInspection(mo, 'good', 'Walls, paint and ceilings');
    const cmp = await compareInspections(db, tenantId, leaseId);
    expect(cmp.rows.filter((r) => r.worse).map((r) => r.area)).toEqual(['Walls, paint and ceilings']);
    const [d] = await listMoveOuts(db, tenantId);
    await expect(prepareDisposition(db, tenantId, actor, d!.id, [{ description: 'Patch and paint bedroom wall', amountMinor: 25_000, category: 'damage' }])).rejects.toThrow(/beyond normal wear/);
    await expect(prepareDisposition(db, tenantId, actor, d!.id, [{ description: 'Patch and paint bedroom wall', amountMinor: 25_000, category: 'damage', beyondWear: true }])).rejects.toThrow(/photo or invoice/);
    const invoice = await uploadDocument(db, tenantId, actor, { subjectType: 'lease', subjectId: leaseId, kind: 'invoice', title: 'Painter invoice' }, pdf('painter.pdf'));
    await prepareDisposition(db, tenantId, actor, d!.id, [{ description: 'Patch and paint bedroom wall', amountMinor: 25_000, category: 'damage', beyondWear: true, area: 'Walls, paint and ceilings', documentId: invoice }]);
    await recordKeysAndPossession(db, tenantId, actor, d!.id, { keys: 2, returnedOn: await daysAgo(1), note: 'Garage remote too' });
    const turnId = (await listMoveOuts(db, tenantId))[0]!.turnoverId!;
    let t = await getChecklist(db, tenantId, turnId);
    expect(t.items.filter((i) => i.auto && i.done).map((i) => i.key).sort()).toEqual(['keys_back', 'move_out_inspection', 'repairs']);
    for (const key of ['rekey', 'smoke', 'clean', 'utilities']) await tickChecklistItem(db, tenantId, actor, turnId, { key, done: true });
    await approveChecklist(db, tenantId, broker, turnId);
    t = await getChecklist(db, tenantId, turnId);
    expect(t.status).toBe('approved');
    expect(await withTenant(db, tenantId, (tx) => marketingBlockTx(tx, unitId))).toBeNull();
  });
});

describe('brokerage records', () => {
  it('keeps accommodation requests, disputes and complaints with deadlines and sign-off', async () => {
    const acc = await addAccommodationRequest(db, tenantId, actor, { partyId: tenantParty, kind: 'accommodation', request: 'Assistance animal in a no-pet home', receivedOn: await daysAgo(0) });
    await expect(decideAccommodation(db, tenantId, actor, acc, { status: 'denied' })).rejects.toThrow(/reason/);
    await decideAccommodation(db, tenantId, actor, acc, { status: 'approved', note: 'Pet rules waived; no pet fee' });
    expect((await listAccommodations(db, tenantId))[0]).toMatchObject({ status: 'approved', late: false });
    const dis = await openDispute(db, tenantId, actor, { partyId: ownerParty, subject: 'statement', propertyId, amountMinor: 12_500, summary: 'Owner says the November repair was billed twice', receivedOn: await daysAgo(0) });
    await resolveDispute(db, tenantId, actor, dis, { status: 'resolved', resolution: 'Duplicate bill voided; credit on December statement' });
    expect((await listDisputes(db, tenantId))[0]!.status).toBe('resolved');
    const c = await logComplaint(db, tenantId, actor, { source: 'trec', fromName: 'TREC Enforcement', summary: 'Request for trust records for 1 Elm', receivedOn: await daysAgo(0), dueOn: await daysAgo(-14) });
    await expect(closeComplaint(db, tenantId, broker, c)).rejects.toThrow(/Answer/);
    await respondComplaint(db, tenantId, actor, c, { response: 'Records sent by email', respondedOn: await daysAgo(0) });
    await expect(closeComplaint(db, tenantId, actor, c)).rejects.toThrow(/different person/);
    await closeComplaint(db, tenantId, broker, c);
  });

  it('alerts on expiring licenses, and a legal hold stops removals and disposal', async () => {
    await saveLicense(db, tenantId, actor, { kind: 'broker_license', holder: 'Mark Vera', number: '0123456', expiresOn: await daysAgo(-20) });
    expect(await recordDeadlines(db, tenantId)).toBeGreaterThan(0);
    const doc = await uploadDocument(db, tenantId, actor, { subjectType: 'property', subjectId: propertyId, kind: 'other', title: 'Old notice' }, pdf('old.pdf'));
    const hold = await placeLegalHold(db, tenantId, actor, { subjectType: 'property', subjectId: propertyId, reason: 'Owner dispute may go to court' });
    await expect(removeDocument(db, tenantId, actor, doc)).rejects.toThrow(/legal hold/);
    await expect(logDisposal(db, tenantId, actor, { what: 'Paper files 2019', method: 'shredded', disposedOn: await daysAgo(0) })).rejects.toThrow(/legal hold/);
    await expect(releaseLegalHold(db, tenantId, broker, hold, 'Settled')).rejects.toThrow(/business owner/);
    await releaseLegalHold(db, tenantId, actor, hold, 'Settled in writing');
    await expect(logDisposal(db, tenantId, actor, { what: 'Paper files', recordsTo: await daysAgo(30), method: 'shredded', disposedOn: await daysAgo(0) })).rejects.toThrow(/four years/);
    await logDisposal(db, tenantId, actor, { what: 'Paper files 2019-2021', recordsTo: '2021-12-31', method: 'shredded', disposedOn: await daysAgo(0), witness: 'Gap Broker' });
    await removeDocument(db, tenantId, actor, doc);
  });

  it('reads an OFX bank file', () => {
    expect(ofxToCsv('<OFX><STMTTRN><DTPOSTED>20261103<TRNAMT>+1800.00<NAME>DEPOSIT</STMTTRN></OFX>')).toBe('2026-11-03,1800.00,DEPOSIT');
  });
});
