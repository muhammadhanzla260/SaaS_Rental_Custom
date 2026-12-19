import { randomUUID } from 'node:crypto';
import { afterAll, describe, expect, it } from 'vitest';
import { sql } from 'drizzle-orm';
import { customerSchema } from '@rental/kernel';
import { schema, setupWorkspace, testDb } from '../testing';
import { withTenant } from '@rental/platform-db';
import { createCustomer } from '@rental/platform';
import { P } from '../domain/settings';
import { acceptBill, addBill, approveVendorPayments, clearOwnerContribution, listBills, prepareVendorPayments, recordOwnerContribution, requestOwnerContribution, vendorSubmitInvoice, voidVendorPayments } from './bills';
import { setPropertySetting } from './config';
import { assignVendor, cancelWorkOrder, createWorkOrder, decideStaffApproval, jobForVendor, ownerDecideApproval, pendingApprovals, recordOwnerApproval, setEstimate, vendorCompleteJob, vendorRespondJob, vendorScheduleJob, vendorSendEstimate, workOrderDetail } from './maintenance';
import { postCharge, recordManualReceipt } from './rent';
import { createLease, createProperty, setupTrustAccounting } from './setup';
import { saveVendor } from './vendors';

const app = testDb(process.env.DATABASE_URL!, { max: 4 });
const owner = testDb(process.env.DATABASE_URL_OWNER!, { max: 1 });
const db = app.db;
const run = randomUUID().slice(0, 8);
const jordan = { type: 'user' as const, userId: `mj-${run}`, role: 'owner' };
const alex = { type: 'user' as const, userId: `ma-${run}`, role: 'admin' };
const day = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);

afterAll(async () => {
  await app.client.end();
  await owner.client.end();
});

async function workspace(rentMinor = 180_000) {
  for (const u of [jordan, alex]) await owner.db.insert(schema.users).values({ id: u.userId, name: u.userId, email: `${u.userId}@example.test` }).onConflictDoNothing();
  const tenantId = (await setupWorkspace(db, { userId: jordan.userId }, {
    slug: `mt-${randomUUID().slice(0, 8)}`, name: 'Repairs',
    location: { name: 'Austin', code: 'AUS', address: { line1: '1', city: 'Austin', country: 'US', lat: 30, lng: -97 } },
  })).id;
  await owner.db.insert(schema.memberships).values({ tenantId, userId: alex.userId, role: 'admin' });
  const bank = { institution: 'Bank', title: 'T', routingNumber: '111000025', accountNumber: '000123456' };
  await setupTrustAccounting(db, tenantId, jordan, { trust: bank, operating: bank });
  const person = async (who: string) => (await createCustomer(db, tenantId, jordan, customerSchema.parse({ firstName: who, lastName: 'P', email: `${who}-${randomUUID().slice(0, 6)}@example.test`, phone: '+12105550100', address: { country: 'US' } }))).id;
  const olive = await person('olive');
  const p = await createProperty(db, tenantId, jordan, { code: 'H', name: 'Elm House', line1: '1 Elm', city: 'Austin', region: 'TX', owners: [{ partyId: olive, shareBp: 10_000 }], managementBp: 800, startsOn: '2020-01-01' });
  const terry = await person('terry');
  const leaseId = await createLease(db, tenantId, jordan, { unitId: p.unitId, tenantPartyId: terry, startsOn: '2025-01-01', rentMinor, chargePlacementFee: false });
  // Rent received by bank transfer (cleared): the owner has money in trust.
  await postCharge(db, tenantId, jordan, { leaseId, code: 'rent', amountMinor: rentMinor, dueOn: day(-1) });
  await recordManualReceipt(db, tenantId, jordan, { leaseId, amountMinor: rentMinor, method: 'transfer_in', idempotencyKey: `m-${randomUUID()}` });
  const vince = await person('vince');
  await saveVendor(db, tenantId, jordan, { partyId: vince, trade: 'Plumbing', insuranceExpiresOn: day(200), w9Status: 'received' });
  const ownerBalance = () => withTenant(db, tenantId, async (tx) => Number((await tx.execute<{ n: string }>(sql`select coalesce(sum(b.balance_minor), 0)::text as n from platform.ledger_balances b
    join platform.ledger_accounts a on a.id = b.account_id and a.tenant_id = b.tenant_id where a.code = '2000'`))[0]!.n));
  const dueToOperating = () => withTenant(db, tenantId, async (tx) => Number((await tx.execute<{ n: string }>(sql`select coalesce(sum(b.balance_minor), 0)::text as n from platform.ledger_balances b
    join platform.ledger_accounts a on a.id = b.account_id and a.tenant_id = b.tenant_id where a.code = '2400'`))[0]!.n));
  const messages = (type: string) => withTenant(db, tenantId, async (tx) => Array.from(await tx.execute<{ to_address: string | null; meta: { fields?: Record<string, string> } }>(
    sql`select to_address, meta from messages where type = ${type} order by created_at`)));
  return { tenantId, propertyId: p.propertyId, leaseId, olive, terry, vince, person, ownerBalance, dueToOperating, messages };
}

describe('repairs', () => {
  it('asks the owner above their limit and a second person above the company limit, by the settings', async () => {
    const w = await workspace();
    const small = await createWorkOrder(db, w.tenantId, jordan, { propertyId: w.propertyId, title: 'Loose handle', estimateMinor: 20_000 });
    expect((await workOrderDetail(db, w.tenantId, small.id))!.approval).toBe('none');
    const mid = await createWorkOrder(db, w.tenantId, jordan, { propertyId: w.propertyId, title: 'Water heater', estimateMinor: 60_000 });
    expect((await workOrderDetail(db, w.tenantId, mid.id))!.approvals.map((a) => a.level)).toEqual(['owner']);
    expect((await w.messages('prop_repair_approval'))[0]!.meta.fields).toMatchObject({ 'repair.amount': '$600.00', 'job.title': 'Water heater' });
    const big = await createWorkOrder(db, w.tenantId, jordan, { propertyId: w.propertyId, title: 'New roof', estimateMinor: 150_000 });
    expect((await workOrderDetail(db, w.tenantId, big.id))!.approvals.map((a) => a.level).sort()).toEqual(['owner', 'staff']);
    await setPropertySetting(db, w.tenantId, jordan, P.emergencySkipsOwner.key, true);
    const urgent = await createWorkOrder(db, w.tenantId, jordan, { propertyId: w.propertyId, title: 'Burst pipe', priority: 'emergency', estimateMinor: 60_000 });
    expect((await workOrderDetail(db, w.tenantId, urgent.id))!.approval).toBe('none');
    await setPropertySetting(db, w.tenantId, jordan, P.emergencySkipsOwner.key, false);
    await setEstimate(db, w.tenantId, jordan, urgent.id, 61_000);
    expect((await workOrderDetail(db, w.tenantId, urgent.id))!.approval).toBe('pending');

    const staff = (await pendingApprovals(db, w.tenantId)).find((a) => a.level === 'staff')!;
    await expect(decideStaffApproval(db, w.tenantId, jordan, staff.id, { decision: 'approved' })).rejects.toThrow(/Someone other/);
    await decideStaffApproval(db, w.tenantId, alex, staff.id, { decision: 'approved' });
    const ownerAsk = (await pendingApprovals(db, w.tenantId)).find((a) => a.level === 'owner' && a.workOrderId === big.id)!;
    await expect(ownerDecideApproval(db, w.tenantId, w.terry, ownerAsk.id, { decision: 'approved' })).rejects.toThrow(/Not found/);
    await ownerDecideApproval(db, w.tenantId, w.olive, ownerAsk.id, { decision: 'approved', note: 'Go ahead' });
    expect((await workOrderDetail(db, w.tenantId, big.id))!.approval).toBe('approved');
    const midAsk = (await pendingApprovals(db, w.tenantId)).find((a) => a.workOrderId === mid.id)!;
    await expect(recordOwnerApproval(db, w.tenantId, jordan, midAsk.id, { decision: 'declined', note: '' })).rejects.toThrow(/how the owner/);
    await expect(recordOwnerApproval(db, w.tenantId, jordan, midAsk.id, { decision: 'declined', note: 'Owner called, wants to wait' })).rejects.toThrow(/Someone other/);
    await recordOwnerApproval(db, w.tenantId, alex, midAsk.id, { decision: 'declined', note: 'Owner called, wants to wait' });
    await expect(assignVendor(db, w.tenantId, jordan, mid.id, { vendorPartyId: w.vince })).rejects.toThrow(/declined/);
    await expect(assignVendor(db, w.tenantId, jordan, urgent.id, { vendorPartyId: w.vince })).rejects.toThrow(/waiting for approval/);
  });

  it('sends the job to an insured vendor, who schedules, finishes and invoices through the link', async () => {
    const w = await workspace();
    const job = await createWorkOrder(db, w.tenantId, jordan, { propertyId: w.propertyId, title: 'Kitchen sink leaking', category: 'plumbing', estimateMinor: 25_000, entryNote: 'Key in lockbox 1234' });
    const nobody = await w.person('nora');
    await saveVendor(db, w.tenantId, jordan, { partyId: nobody, trade: 'Handyman' });
    await expect(assignVendor(db, w.tenantId, jordan, job.id, { vendorPartyId: nobody })).rejects.toThrow(/no insurance/);
    const link = await assignVendor(db, w.tenantId, jordan, job.id, { vendorPartyId: w.vince });
    const token = link.split('/job/')[1]!;
    expect((await w.messages('prop_job_assigned'))[0]!.meta.fields!.job_link).toBe(link);
    const seen = await jobForVendor(db, token);
    expect(seen).toMatchObject({ title: 'Kitchen sink leaking', entry_note: 'Key in lockbox 1234', address: '1 Elm, Austin' });
    expect(seen!.tenant).toMatch(/terry/);
    expect(await jobForVendor(db, 'x'.repeat(32))).toBeNull();
    await vendorScheduleJob(db, token, day(3));
    await vendorCompleteJob(db, token, 'Replaced the trap', [{ bytes: Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1]), mime: 'image/jpeg', filename: 'photo.jpg' }]);
    expect((await w.messages('prop_repair_update')).map((m) => m.meta.fields!['job.status'])).toEqual([expect.stringMatching(/^is scheduled for/), 'is done. Please tell us in your portal if it is fixed']);
    const billId = await vendorSubmitInvoice(db, token, { amountMinor: 24_000, invoiceNumber: 'INV-7' });
    expect((await listBills(db, w.tenantId))[0]).toMatchObject({ id: billId, status: 'submitted' });
    await acceptBill(db, w.tenantId, jordan, billId);
    // Within the approved estimate: no new approval.
    expect((await listBills(db, w.tenantId))[0]).toMatchObject({ status: 'open', approval: 'ok' });
    await expect(addBill(db, w.tenantId, jordan, { vendorPartyId: w.vince, workOrderId: job.id, amountMinor: 1_000, invoiceNumber: 'inv-7' })).rejects.toThrow(/already entered/);
    const events = (await workOrderDetail(db, w.tenantId, job.id))!.events.map((e) => e.kind);
    expect(events).toEqual(expect.arrayContaining(['created', 'estimate', 'assigned', 'status', 'bill']));
    await expect(cancelWorkOrder(db, w.tenantId, jordan, job.id, 'no longer')).rejects.toThrow(/already closed/);
  });

  it('lets the vendor quote, accept or turn down the job, and lets staff open the link again (QA DR-20)', async () => {
    const w = await workspace();
    const job = await createWorkOrder(db, w.tenantId, jordan, { propertyId: w.propertyId, title: 'Fence down', category: 'general' });
    const link = await assignVendor(db, w.tenantId, jordan, job.id, { vendorPartyId: w.vince });
    const token = link.split('/job/')[1]!;
    expect((await workOrderDetail(db, w.tenantId, job.id))!.jobLink).toBe(link);
    await vendorSendEstimate(db, token, { amountMinor: 32_500, note: 'Two panels' });
    let d = (await workOrderDetail(db, w.tenantId, job.id))!;
    // The vendor's number is shown, never applied by itself.
    expect(d).toMatchObject({ vendorEstimate: '32500', vendorEstimateNote: 'Two panels', estimate: null });
    await vendorRespondJob(db, token, { answer: 'accept' });
    expect((await jobForVendor(db, token))!.vendor_response).toBe('accepted');
    await expect(vendorRespondJob(db, token, { answer: 'decline', reason: 'x' })).rejects.toThrow(/why/);
    await vendorRespondJob(db, token, { answer: 'decline', reason: 'Truck broke down' });
    d = (await workOrderDetail(db, w.tenantId, job.id))!;
    expect(d).toMatchObject({ status: 'open', vendorResponse: 'declined', vendorDeclineReason: 'Truck broke down' });
    await expect(vendorScheduleJob(db, token, day(2))).rejects.toThrow(/turned this job down/);
    await expect(vendorCompleteJob(db, token, null, [])).rejects.toThrow(/turned this job down/);
    await expect(vendorSubmitInvoice(db, token, { amountMinor: 1_000 })).rejects.toThrow(/turned this job down/);
    expect((await jobForVendor(db, token))!.vendor_response).toBe('declined');
    // Sending again starts fresh, with a new link; the old one stops working.
    const again = await assignVendor(db, w.tenantId, jordan, job.id, { vendorPartyId: w.vince });
    expect(again).not.toBe(link);
    expect(await jobForVendor(db, token)).toBeNull();
    d = (await workOrderDetail(db, w.tenantId, job.id))!;
    expect(d).toMatchObject({ jobLink: again, vendorResponse: null, vendorEstimate: null });
    // Picking a date counts as taking the job.
    await vendorScheduleJob(db, again.split('/job/')[1]!, day(2));
    expect((await workOrderDetail(db, w.tenantId, job.id))!.vendorResponse).toBe('accepted');
  });
});

describe('paying vendors', () => {
  it('pays from the owner money with the maintenance fee, approved by a second person', async () => {
    const w = await workspace();
    await setPropertySetting(db, w.tenantId, jordan, P.maintenanceMarkupBp.key, 1_000);
    const before = await w.ownerBalance();
    const before2400 = await w.dueToOperating();
    await addBill(db, w.tenantId, jordan, { vendorPartyId: w.vince, propertyId: w.propertyId, amountMinor: 20_000, invoiceNumber: 'A1' });
    const unpaidW9 = await w.person('wade');
    await saveVendor(db, w.tenantId, jordan, { partyId: unpaidW9, trade: 'Yard', insuranceExpiresOn: day(100) });
    await addBill(db, w.tenantId, jordan, { vendorPartyId: unpaidW9, propertyId: w.propertyId, amountMinor: 5_000 });
    const prep = await prepareVendorPayments(db, w.tenantId, jordan);
    expect(prep).toMatchObject({ count: 1, totalMinor: 20_000 });
    expect(prep.skipped[0]!.reason).toMatch(/W-9/);
    await expect(approveVendorPayments(db, w.tenantId, jordan, prep.batchId!)).rejects.toThrow(/Someone else/);
    await approveVendorPayments(db, w.tenantId, alex, prep.batchId!);
    expect(await w.ownerBalance()).toBe(before - 22_000);
    expect(await w.dueToOperating()).toBe(before2400 + 2_000);
    expect((await listBills(db, w.tenantId)).find((b) => b.invoice === 'A1')!.status).toBe('paid');
  });

  it('never pays more than the owner has: asks the owner to add money, then pays once it clears', async () => {
    const w = await workspace(100_000);
    await setPropertySetting(db, w.tenantId, jordan, P.emergencySkipsOwner.key, true);
    const have = await w.ownerBalance();
    const job = await createWorkOrder(db, w.tenantId, jordan, { propertyId: w.propertyId, title: 'AC unit', priority: 'emergency' });
    await addBill(db, w.tenantId, jordan, { vendorPartyId: w.vince, workOrderId: job.id, amountMinor: have + 50_000, invoiceNumber: 'BIG' });
    // Over the company limit: a second person approves the bill (the owner step is skipped for an emergency).
    const ask = (await pendingApprovals(db, w.tenantId)).find((a) => a.subjectType === 'bill')!;
    expect(ask.level).toBe('staff');
    await decideStaffApproval(db, w.tenantId, alex, ask.id, { decision: 'approved' });
    let prep = await prepareVendorPayments(db, w.tenantId, jordan);
    expect(prep.count).toBe(0);
    expect(prep.shortfalls[0]).toMatchObject({ ownerPartyId: w.olive, shortMinor: 50_000 });
    const [cid] = await requestOwnerContribution(db, w.tenantId, jordan, { propertyId: w.propertyId, amountMinor: 50_000, reason: 'AC unit replacement', workOrderId: job.id });
    expect((await w.messages('prop_owner_contribution'))[0]!.meta.fields).toMatchObject({ 'contribution.amount': '$500.00' });
    await recordOwnerContribution(db, w.tenantId, jordan, cid!, { amountMinor: 50_000, method: 'check' });
    prep = await prepareVendorPayments(db, w.tenantId, jordan);
    expect(prep.count).toBe(0);
    await clearOwnerContribution(db, w.tenantId, jordan, cid!);
    prep = await prepareVendorPayments(db, w.tenantId, jordan);
    expect(prep.count).toBe(1);
    await voidVendorPayments(db, w.tenantId, jordan, prep.batchId!);
    expect((await listBills(db, w.tenantId))[0]!.status).toBe('open');
    prep = await prepareVendorPayments(db, w.tenantId, jordan);
    await approveVendorPayments(db, w.tenantId, alex, prep.batchId!);
    expect(await w.ownerBalance()).toBe(0);
  });
});
