/** The repair flow end to end: the tenant's photo, the office's check, the owner's limit, the vendor, and the proof it is fixed. */
import { randomUUID } from 'node:crypto';
import { afterAll, describe, expect, it } from 'vitest';
import { sql } from 'drizzle-orm';
import { customerSchema } from '@rental/kernel';
import { createCustomer } from '@rental/platform';
import { withTenant } from '@rental/platform-db';
import { schema, setupWorkspace, testDb } from '../testing';
import { P } from '../domain/settings';
import { renderPropertyMessage } from '../domain/render';
import { setPropertySetting } from './config';
import { portalDocumentFile } from './documents';
import { assessWorkOrder, assignVendor, cancelWorkOrder, completeWorkOrder, createWorkOrder, jobForVendor, jobPhotoFile, ownerDecideApproval, pendingApprovals, setEstimate, vendorCompleteJob, vendorScheduleJob, vendorSendEstimate, workOrderDetail } from './maintenance';
import { ownerOverview, ownerRepair } from './portal';
import { tenantRepair, tenantRepairs, tenantRequestRepair } from './requests';
import { createLease, createProperty, setupTrustAccounting } from './setup';
import { saveVendor } from './vendors';

const app = testDb(process.env.DATABASE_URL!, { max: 4 });
const owner = testDb(process.env.DATABASE_URL_OWNER!, { max: 1 });
const db = app.db;
const jordan = { type: 'user' as const, userId: `rf-${randomUUID().slice(0, 8)}`, role: 'owner' };
const day = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);
const photo = (filename = 'leak.jpg') => ({ bytes: Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]), mime: 'image/jpeg', filename });

afterAll(async () => {
  await app.client.end();
  await owner.client.end();
});

async function workspace() {
  await owner.db.insert(schema.users).values({ id: jordan.userId, name: 'Jordan', email: `${jordan.userId}@example.test` }).onConflictDoNothing();
  const tenantId = (await setupWorkspace(db, { userId: jordan.userId }, {
    slug: `rf-${randomUUID().slice(0, 8)}`, name: 'Repairs',
    location: { name: 'Austin', code: 'AUS', address: { line1: '1', city: 'Austin', country: 'US', lat: 30, lng: -97 } },
  })).id;
  const bank = { institution: 'Bank', title: 'T', routingNumber: '111000025', accountNumber: '000123456' };
  await setupTrustAccounting(db, tenantId, jordan, { trust: bank, operating: bank });
  const person = async (who: string) => (await createCustomer(db, tenantId, jordan, customerSchema.parse({ firstName: who, lastName: 'P', email: `${who}-${randomUUID().slice(0, 6)}@example.test`, phone: '+12105550100', address: { country: 'US' } }))).id;
  const [olive, other, terry, tom, vince] = [await person('olive'), await person('other'), await person('terry'), await person('tom'), await person('vince')];
  const home = async (code: string, ownerId: string, tenantParty: string) => {
    const p = await createProperty(db, tenantId, jordan, { code, name: `${code} House`, line1: '1 Elm', city: 'Austin', region: 'TX', owners: [{ partyId: ownerId, shareBp: 10_000 }], managementBp: 800, startsOn: '2020-01-01' });
    await createLease(db, tenantId, jordan, { unitId: p.unitId, tenantPartyId: tenantParty, startsOn: '2025-01-01', rentMinor: 180_000, chargePlacementFee: false });
    return p.propertyId;
  };
  await home('Elm', olive, terry);
  await home('Oak', other, tom);
  await saveVendor(db, tenantId, jordan, { partyId: vince, trade: 'Plumbing', insuranceExpiresOn: day(200), w9Status: 'received' });
  const news = async (type: string) => (await withTenant(db, tenantId, async (tx) => Array.from(await tx.execute<{ f: Record<string, string> }>(
    sql`select meta->'fields' as f from public.messages where type = ${type} order by created_at`)))).map((m) => m.f);
  const report = (urgent = false) => tenantRequestRepair(db, tenantId, terry, { title: 'Sink leaking', urgent, requestKey: randomUUID() }, [photo()]);
  return { tenantId, olive, other, terry, tom, vince, news, report };
}

describe('the repair flow', () => {
  it('needs a photo from the tenant, and the same form sent twice is one ticket', async () => {
    const w = await workspace();
    await expect((async () => tenantRequestRepair(db, w.tenantId, w.terry, { title: 'Sink leaking' }, []))()).rejects.toThrow(/Take a photo/);
    const requestKey = randomUUID();
    const send = () => tenantRequestRepair(db, w.tenantId, w.terry, { title: 'Sink leaking', requestKey }, [photo()]);
    const [a, b] = await Promise.all([send(), send()]);
    expect(a.id).toBe(b.id);
    expect(await tenantRepairs(db, w.tenantId, w.terry)).toHaveLength(1);
    expect((await w.news('prop_repair_update'))[0]!['job.status']).toMatch(/^was received/);
    expect((await w.news('prop_approval_needed'))[0]!['alert.what']).toMatch(/Repair request .* from a tenant/);
    // A neighbour sees nothing of it.
    expect(await tenantRepair(db, w.tenantId, w.tom, a.id)).toBeNull();
    expect(await ownerRepair(db, w.tenantId, w.other, a.id)).toBeNull();
  });

  it('within the limit: goes ahead without the owner, who is emailed at each step and sees the proof', async () => {
    const w = await workspace();
    const job = await w.report(true);
    expect((await assessWorkOrder(db, w.tenantId, jordan, job.id, { urgent: true, estimateMinor: 50_000 })).asked).toEqual([]);
    const link = await assignVendor(db, w.tenantId, jordan, job.id, { vendorPartyId: w.vince });
    const token = link.split('/job/')[1]!;
    const seen = (await jobForVendor(db, token))!;
    expect(seen.work).toBe('go');
    expect(seen).not.toHaveProperty('estimate_minor');
    expect(seen.photos).toHaveLength(1);
    expect((await jobPhotoFile(db, token, seen.photos[0]!.id))!.mime).toBe('image/jpeg');
    expect(await jobPhotoFile(db, token, randomUUID())).toBeNull();
    await vendorScheduleJob(db, token, day(1));
    await expect(vendorCompleteJob(db, token, 'New trap.', [])).rejects.toThrow(/photo of the finished work/);
    await vendorCompleteJob(db, token, 'New trap.', [photo('done.jpg')]);
    const news = await w.news('prop_repair_owner');
    expect(news.map((n) => n['job.status'])).toEqual([
      expect.stringMatching(/^is urgent and is going ahead. Expected cost: \$500.00. This is within the \$500.00/),
      expect.stringMatching(/^is booked for/), 'is done: New trap. A photo of the finished work is in your portal']);
    expect(news[0]!.portal_link).toContain(`/repairs/${job.id}`);
    expect(await w.news('prop_repair_approval')).toEqual([]);
    const mine = (await ownerRepair(db, w.tenantId, w.olive, job.id))!;
    expect(mine.photos.map((p) => p.proof)).toEqual([false, true]);
    expect(mine.events.slice(0, 3).map((e) => e.body)).toEqual([expect.stringMatching(/^Reported/), 'Checked by the office: urgent', 'Expected cost set to $500.00']);
    expect(await portalDocumentFile(db, w.tenantId, 'owner', w.olive, mine.photos[1]!.id)).not.toBeNull();
    expect(await portalDocumentFile(db, w.tenantId, 'owner', w.other, mine.photos[1]!.id)).toBeNull();
    // The tenant follows the job but is never shown the cost.
    expect(JSON.stringify(await tenantRepair(db, w.tenantId, w.terry, job.id))).not.toContain('$');
  });

  it('above the limit: waits for the owner even when urgent, unless the setting says otherwise', async () => {
    const w = await workspace();
    const job = await w.report(true);
    expect((await assessWorkOrder(db, w.tenantId, jordan, job.id, { urgent: true, estimateMinor: 50_001 })).asked).toEqual(['owner']);
    await expect(assignVendor(db, w.tenantId, jordan, job.id, { vendorPartyId: w.vince })).rejects.toThrow(/waiting for approval/);
    await expect(completeWorkOrder(db, w.tenantId, jordan, job.id, null, { photos: [photo()] })).rejects.toThrow(/waiting for approval/);
    expect((await w.news('prop_repair_approval'))[0]!.portal_link).toContain(`/repairs/${job.id}`);
    const view = await ownerOverview(db, w.tenantId, w.olive);
    expect(view.approvals[0]).toMatchObject({ workOrderId: job.id, amount: '50001' });
    expect(view.repairs[0]).toMatchObject({ waiting: true });
    await ownerDecideApproval(db, w.tenantId, w.olive, view.approvals[0]!.id, { decision: 'approved', note: 'Yes' });
    expect((await w.news('prop_approval_needed')).map((n) => n['alert.what'])).toContainEqual(expect.stringMatching(/^The owner approved \$500.01 .*Send it to a vendor/));
    // They approved it themselves, so no "going ahead" email on top.
    expect(await w.news('prop_repair_owner')).toEqual([]);
    await assignVendor(db, w.tenantId, jordan, job.id, { vendorPartyId: w.vince });

    await setPropertySetting(db, w.tenantId, jordan, P.emergencySkipsOwner.key, true);
    const burst = await w.report(true);
    expect((await assessWorkOrder(db, w.tenantId, jordan, burst.id, { urgent: true, estimateMinor: 90_000 })).asked).toEqual([]);
    // The office says it is not urgent after all: now the owner is asked, for the same cost.
    expect((await assessWorkOrder(db, w.tenantId, jordan, burst.id, { urgent: false, estimateMinor: null })).asked).toEqual(['owner']);
  });

  it('cost not known: the vendor sends a price first and cannot finish until the cost is agreed', async () => {
    const w = await workspace();
    const job = await w.report();
    await assessWorkOrder(db, w.tenantId, jordan, job.id, { urgent: false, estimateMinor: null });
    const token = (await assignVendor(db, w.tenantId, jordan, job.id, { vendorPartyId: w.vince })).split('/job/')[1]!;
    const [mail] = await w.news('prop_job_assigned');
    expect(renderPropertyMessage('prop_job_assigned', 'email', mail!, 'M&G')!.text).toMatch(/send us your price first/);
    expect((await jobForVendor(db, token))!.work).toBe('quote');
    await expect(vendorCompleteJob(db, token, null, [photo()])).rejects.toThrow(/Send your price first/);
    await vendorSendEstimate(db, token, { amountMinor: 80_000 });
    await setEstimate(db, w.tenantId, jordan, job.id, 80_000);
    expect((await jobForVendor(db, token))!.work).toBe('waiting');
    await expect(vendorScheduleJob(db, token, day(1))).rejects.toThrow(/waiting for approval/);
    expect(await w.news('prop_job_go_ahead')).toEqual([]);
    const [ask] = await pendingApprovals(db, w.tenantId);
    await ownerDecideApproval(db, w.tenantId, w.olive, ask!.id, { decision: 'approved' });
    expect((await w.news('prop_job_go_ahead'))[0]!.job_link).toContain(token);
    expect((await jobForVendor(db, token))!.work).toBe('go');
    await vendorScheduleJob(db, token, day(1));
    await vendorCompleteJob(db, token, null, [photo()]);
  });

  it('a declined cost can be lowered, an approved one kept when it drops, and asked again when it rises', async () => {
    const w = await workspace();
    const job = await w.report();
    const decide = async (decision: string) => ownerDecideApproval(db, w.tenantId, w.olive, (await pendingApprovals(db, w.tenantId))[0]!.id, { decision });
    const state = async () => (await workOrderDetail(db, w.tenantId, job.id))!.approval;
    await setEstimate(db, w.tenantId, jordan, job.id, 90_000);
    await decide('declined');
    expect(await state()).toBe('declined');
    await setEstimate(db, w.tenantId, jordan, job.id, 70_000);
    expect(await state()).toBe('pending');
    await decide('approved');
    expect(await state()).toBe('approved');
    expect(await setEstimate(db, w.tenantId, jordan, job.id, 65_000)).toEqual([]);
    expect(await state()).toBe('approved');
    expect(await setEstimate(db, w.tenantId, jordan, job.id, 71_000)).toEqual(['owner']);
    await decide('declined');
    expect(await setEstimate(db, w.tenantId, jordan, job.id, 30_000)).toEqual([]);
    expect(await state()).toBe('none');
    await assignVendor(db, w.tenantId, jordan, job.id, { vendorPartyId: w.vince });
  });

  it('staff finish with a photo or a reason; closing a job tells the tenant, and the owner only if they knew of it', async () => {
    const w = await workspace();
    const job = await createWorkOrder(db, w.tenantId, jordan, { propertyId: (await ownerHome(w))!, title: 'Loose handle', estimateMinor: 5_000 });
    await expect(completeWorkOrder(db, w.tenantId, jordan, job.id, 'Tightened', {})).rejects.toThrow(/say why there is none/);
    await completeWorkOrder(db, w.tenantId, jordan, job.id, 'Tightened', { noPhotoReason: 'Nothing to see' });
    const before = (await w.news('prop_repair_owner')).length;
    const other = await w.report();
    await cancelWorkOrder(db, w.tenantId, jordan, other.id, 'Reported twice.');
    expect((await w.news('prop_repair_update')).at(-1)!['job.status']).toBe('was closed by the office: Reported twice');
    expect((await w.news('prop_repair_owner')).length).toBe(before);
  });
});

const ownerHome = async (w: { tenantId: string; olive: string }) => (await ownerOverview(db, w.tenantId, w.olive)).properties[0]?.id;
