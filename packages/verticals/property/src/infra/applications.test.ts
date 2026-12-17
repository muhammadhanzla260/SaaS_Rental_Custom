/** Phase E: listings, applications, screening, decisions, signing, the disclosure gate and move-in. */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { sql } from 'drizzle-orm';
import { customerSchema } from '@rental/kernel';
import { schema, setupWorkspace, testDb } from '../testing';
import { withTenant } from '@rental/platform-db';
import { createCustomer } from '@rental/platform';
import { createProperty, setupTrustAccounting } from './setup';
import { postCharge, recordManualReceipt } from './rent';
import { uploadDocument } from './documents';
import {
  applicationByToken, completeMoveIn, decideApplication, leaseFromApplication, listDisclosures, moveInChecklist, publicListing, publicListings, recordScreeningResult, runScreening,
  saveDisclosure, saveListing, sendForSignature, setApplicationFee, setListingStatus, signingView, signLease, submitApplication, tickMoveInItem, withdrawApplication, saveMoveInDetails,
} from './applications';
import { setPropertySetting } from './config';
import { finalizeInspection, getInspection, saveInspection, startInspection } from './inspections';
import { listConnections, removeConnection, saveConnection } from './connections';
import { P } from '../domain/settings';

const app = testDb(process.env.DATABASE_URL!, { max: 4 });
const owner = testDb(process.env.DATABASE_URL_OWNER!, { max: 1 });
const db = app.db;
const run = randomUUID().slice(0, 8);
const actor = { type: 'user' as const, userId: `lease-${run}`, role: 'owner' };
const slug = `leasing-${run}`;
const today = new Date().toISOString().slice(0, 10);
let tenantId = '';
let unitIds: string[] = [];
const q = <T extends Record<string, unknown>>(query: ReturnType<typeof sql>) => withTenant(db, tenantId, async (tx) => Array.from(await tx.execute<T>(query)));

beforeAll(async () => {
  await owner.db.insert(schema.users).values({ id: actor.userId, name: 'Leasing', email: `lease-${run}@example.test` });
  tenantId = (await setupWorkspace(db, { userId: actor.userId }, {
    slug, name: 'M and G leasing', verticals: ['property'],
    location: { name: 'San Antonio', code: 'SAT', address: { line1: '1 Main', city: 'San Antonio', country: 'US', lat: 29.42, lng: -98.49 } },
  } as Parameters<typeof setupWorkspace>[2])).id;
  await owner.db.execute(sql`update public.tenants set verticals = array_append(verticals, 'property') where id = ${tenantId} and not 'property' = any(verticals)`);
  const bank = { institution: 'Test Bank', title: 'M and G', routingNumber: '111000025', accountNumber: '000123456' };
  await setupTrustAccounting(db, tenantId, actor, { trust: bank, operating: bank });
  // The marketing gate (onboarding approval) has its own test; here listings publish freely.
  await setPropertySetting(db, tenantId, actor, P.requireOnboardingApproval.key, false);
  const o = (await createCustomer(db, tenantId, actor, customerSchema.parse({ firstName: 'Olive', lastName: 'Owner', email: `olive-${run}@example.test`, address: { country: 'US' } }))).id;
  for (const code of ['A', 'B']) {
    const p = await createProperty(db, tenantId, actor, { code: `${code}${run.slice(0, 3)}`, name: `Elm ${code}`, line1: `${code} Elm`, city: 'San Antonio', region: 'TX', owners: [{ partyId: o, shareBp: 10_000 }], managementBp: 800, startsOn: '2026-01-01' });
    unitIds.push(p.unitId);
  }
});

afterAll(async () => {
  await app.client.end();
  await owner.client.end();
});

const apply = (listingSlug: string, last: string, extra: Record<string, unknown> = {}) => publicListing(db, slug, listingSlug).then((l) => submitApplication(db, slug, listingSlug, {
  firstName: 'Terry', lastName: last, email: `terry-${last}-${run}@example.test`, phone: '210-555-0101', currentAddress: '9 Oak St, San Antonio', monthlyIncomeMinor: 600_000,
  acknowledged: l!.disclosures.map((d) => d.id), screeningConsent: true, ...extra,
}, '203.0.113.9'));

describe('listings and applications', () => {
  let listingSlug = '';
  let appId = '';
  let token = '';

  it('starts with starter disclosures, marked for staff only, and a wording change makes a new version', async () => {
    const list = await listDisclosures(db, tenantId);
    expect(list.filter((d) => d.stage === 'application').length).toBeGreaterThanOrEqual(2);
    expect(list.every((d) => d.starter)).toBe(true);
    // What applicants and tenants read never holds a note to staff (QA QM-LIVE-03).
    expect(list.some((d) => /placeholder|counsel/i.test(d.body))).toBe(false);
    const flood = list.find((d) => d.title === 'Flood disclosure')!;
    await saveDisclosure(db, tenantId, actor, { id: flood.id, stage: 'lease', title: flood.title, body: flood.body + ' Updated.', active: true });
    expect((await listDisclosures(db, tenantId)).find((d) => d.id === flood.id)).toMatchObject({ version: 2, starter: false });
    // Both wordings are kept (QA JG-08).
    const kept = await q<{ version: number; body: string }>(sql`select version, body from property.disclosure_versions where disclosure_id = ${flood.id} order by version`);
    expect(kept.map((k) => k.version)).toEqual([1, 2]);
    expect(kept[0]!.body).toBe(flood.body);
  });

  it('shows only published listings to the public', async () => {
    const id = await saveListing(db, tenantId, actor, { unitId: unitIds[0]!, headline: '3-bed house near the Pearl', rentMinor: 180_000, depositMinor: 180_000, applicationFeeMinor: 5_000, beds: 3, baths: 2 });
    expect((await publicListings(db, slug))!.listings).toHaveLength(0);
    await setListingStatus(db, tenantId, actor, id, 'published');
    const pub = await publicListings(db, slug);
    expect(pub!.listings).toHaveLength(1);
    listingSlug = pub!.listings[0]!.slug;
    expect(await publicListings(db, 'no-such-workspace-x')).toBeNull();
  });

  it('needs every disclosure ticked and the screening consent', async () => {
    await expect(apply(listingSlug, 'Smith', { acknowledged: [] })).rejects.toThrow(/Please read and tick/);
    await expect(apply(listingSlug, 'Smith', { screeningConsent: false })).rejects.toThrow(/screening/);
    const shown = (await publicListing(db, slug, listingSlug))!.disclosures;
    await expect(apply(listingSlug, 'Smith', { acknowledged: shown.map((d) => `${d.id}:${d.version + 1}`) })).rejects.toThrow(/updated while you were reading/);
    const r = await apply(listingSlug, 'Smith');
    appId = r.id;
    token = r.token;
    expect(await applicationByToken(db, token)).toMatchObject({ status: 'submitted', fee_status: 'due' });
    const [a] = await q<{ disclosures: { version: number }[]; ip: string }>(sql`select disclosures, ip from property.applications where id = ${appId}`);
    expect(a!.disclosures.length).toBeGreaterThanOrEqual(2);
    expect(a!.ip).toBe('203.0.113.9');
  });

  it('screens only after the fee, approves, and turns the applicant into the tenant', async () => {
    await expect(decideApplication(db, tenantId, actor, appId, { decision: 'approved' })).rejects.toThrow(/Screen/);
    await expect(runScreening(db, tenantId, actor, appId)).rejects.toThrow(/fee/);
    await setApplicationFee(db, tenantId, actor, appId, 'paid');
    expect((await runScreening(db, tenantId, actor, appId)).recommendation).toBe('accept');
    await decideApplication(db, tenantId, actor, appId, { decision: 'approved' });
    const leaseId = await leaseFromApplication(db, tenantId, actor, appId, { startsOn: today, rentMinor: 180_000, depositMinor: 180_000 });
    const [a] = await q<{ status: string; lease_id: string }>(sql`select status, lease_id from property.applications where id = ${appId}`);
    expect(a).toEqual({ status: 'leased', lease_id: leaseId });
    const [l] = await q<{ status: string }>(sql`select status from property.listings where slug = ${listingSlug}`);
    expect(l!.status).toBe('closed');
    await expect(leaseFromApplication(db, tenantId, actor, appId, { startsOn: today, rentMinor: 180_000, depositMinor: 0 })).rejects.toThrow(/already turned into a lease/);
  });

  it('declines with the adverse action notice when the screening report was used', async () => {
    const id = await saveListing(db, tenantId, actor, { unitId: unitIds[1]!, headline: 'Duplex unit', rentMinor: 120_000, applicationFeeMinor: 0 });
    await setListingStatus(db, tenantId, actor, id, 'published');
    const s = (await publicListings(db, slug))!.listings.find((x) => x.id === id)!.slug;
    const r = await apply(s, 'Decline');
    expect((await runScreening(db, tenantId, actor, r.id)).recommendation).toBe('decline');
    await expect(decideApplication(db, tenantId, actor, r.id, { decision: 'denied' })).rejects.toThrow(/reason/);
    // A bad report cannot be acted on quietly, and the decision notice cannot be switched off.
    await expect(withdrawApplication(db, tenantId, actor, r.id)).rejects.toThrow(/Decline with a reason/);
    await expect(setPropertySetting(db, tenantId, actor, P.noticesOff.key, ['prop_application_decision'])).rejects.toThrow(/always sent/);
    expect((await decideApplication(db, tenantId, actor, r.id, { decision: 'denied', reason: 'Prior eviction' })).adverseAction).toBe(true);
    const [m] = await q<{ meta: { fields: Record<string, string> } }>(sql`select meta from public.messages where type = 'prop_application_decision' and idempotency_key like ${'%' + r.id + '%'}`);
    expect(m!.meta.fields['decision.text']).toMatch(/consumer report from Test Screening Co.*free copy.*60 days.*dispute/);
    // The same person applying again stays one person.
    const again = await apply(s, 'Decline');
    const parties = await q<{ party_id: string }>(sql`select party_id from property.applications where id in (${r.id}, ${again.id})`);
    expect(new Set(parties.map((p) => p.party_id)).size).toBe(1);
  });

  it('takes a result entered from an outside screening company, keeps the report private, and names the company in a decline', async () => {
    const s = (await publicListings(db, slug))!.listings.find((x) => x.headline === 'Duplex unit')!.slug;
    const r = await apply(s, 'Outside');
    const result = { company: 'Lone Star Screening', address: '5 Commerce St, San Antonio, TX 78205', phone: '(210) 555-0199', recommendation: 'decline' as const, creditScore: 540, evictions: 1 };
    await expect(recordScreeningResult(db, tenantId, actor, r.id, { ...result, address: '' })).rejects.toThrow(/address/);
    await expect(recordScreeningResult(db, tenantId, actor, r.id, result, { filename: 'x.pdf', mime: 'application/pdf', bytes: Buffer.from('not a pdf') })).rejects.toThrow(/PDF/);
    await recordScreeningResult(db, tenantId, actor, r.id, result, { filename: 'report.pdf', mime: 'application/pdf', bytes: Buffer.from('%PDF-1.4 test report') });
    await expect(recordScreeningResult(db, tenantId, actor, r.id, result)).rejects.toThrow(/already screened/);
    const [a] = await q<{ screening_provider: string; screening_ref: string }>(sql`select screening_provider, screening_ref from property.applications where id = ${r.id}`);
    expect(a!.screening_provider).toBe('outside:Lone Star Screening');
    const [d] = await q<{ kind: string; share_owner: boolean; share_tenant: boolean }>(sql`select kind, share_owner, share_tenant from property.documents where id = ${a!.screening_ref}`);
    expect(d).toEqual({ kind: 'id', share_owner: false, share_tenant: false });
    expect((await decideApplication(db, tenantId, actor, r.id, { decision: 'denied', reason: 'Prior eviction' })).adverseAction).toBe(true);
    const [m] = await q<{ meta: { fields: Record<string, string> } }>(sql`select meta from public.messages where type = 'prop_application_decision' and idempotency_key like ${'%' + r.id + '%'}`);
    expect(m!.meta.fields['decision.text']).toMatch(/Lone Star Screening, 5 Commerce St.*\(210\) 555-0199/);
  });
});

describe('connections', () => {
  it('saves keys sealed, shows only a hint, and removes them', async () => {
    await expect(saveConnection(db, tenantId, actor, { kind: 'tax_filing', provider: 'avalara', mode: 'sandbox', fields: { apiToken: 'tok_abcdef1234' } })).rejects.toThrow(/team api id/);
    await expect(saveConnection(db, tenantId, actor, { kind: 'screening', provider: 'avalara', mode: 'sandbox', fields: {} })).rejects.toThrow(/provider/);
    await saveConnection(db, tenantId, actor, { kind: 'tax_filing', provider: 'avalara', mode: 'sandbox', fields: { apiToken: 'tok_abcdef1234', teamId: '42' } });
    const [c] = await listConnections(db, tenantId);
    expect(c).toMatchObject({ kind: 'tax_filing', provider: 'avalara', mode: 'sandbox', hint: '…1234', status: 'saved' });
    const [raw] = await q<{ credentials_enc: string }>(sql`select credentials_enc from property.connections where kind = 'tax_filing'`);
    expect(raw!.credentials_enc).not.toContain('abcdef');
    const [log] = await q<{ n: number }>(sql`select count(*)::int as n from public.audit_log where action = 'connection.saved' and changes::text like '%abcdef%'`);
    expect(log!.n).toBe(0);
    await expect(saveConnection(db, tenantId, { type: 'system' } as never, { kind: 'tax_filing', provider: 'avalara', mode: 'live', fields: { apiToken: 'x', teamId: 'y' } })).rejects.toThrow(/team member/);
    expect(await removeConnection(db, tenantId, actor, 'tax_filing')).toBe(true);
    expect(await listConnections(db, tenantId)).toEqual([]);
  });
});

describe('signing and move-in', () => {
  it('signs with every lease disclosure ticked, then move-in completes only when everything is done', async () => {
    const [a] = await q<{ lease_id: string; party_id: string }>(sql`select lease_id, party_id from property.applications where status = 'leased' limit 1`);
    const leaseId = a!.lease_id;
    await expect(completeMoveIn(db, tenantId, actor, leaseId)).rejects.toThrow(/Lease signed/);
    const pdf = Buffer.from('%PDF-1.4\n1 0 obj<</Type/Catalog>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n');
    const docId = await uploadDocument(db, tenantId, actor, { subjectType: 'lease', subjectId: leaseId, kind: 'lease', title: 'Lease agreement', shareTenant: true }, { filename: 'lease.pdf', mime: 'application/pdf', bytes: pdf });
    const { link } = await sendForSignature(db, tenantId, actor, leaseId, docId);
    const token = link.split('/sign/')[1]!;
    const view = await signingView(db, token);
    expect(view).toMatchObject({ status: 'sent', property: 'Elm A' });
    const all = view!.disclosures.map((d) => d.id);
    await expect(signLease(db, token, { name: 'Someone Else', acknowledged: all, agree: true, ip: null })).rejects.toThrow(/full name/);
    // QA F-36: the right surname with someone else's first name is refused.
    await expect(signLease(db, token, { name: 'Zed Smith', acknowledged: all, agree: true, ip: null })).rejects.toThrow(/full name/);
    await expect(signLease(db, token, { name: 'Terry Smith', acknowledged: all.slice(1), agree: true, ip: null })).rejects.toThrow(/Please read and tick/);
    await signLease(db, token, { name: 'Terry Smith', acknowledged: all, agree: true, ip: '203.0.113.9' });
    await expect(signLease(db, token, { name: 'Terry Smith', acknowledged: all, agree: true, ip: null })).rejects.toThrow(/already signed/);
    const [cert] = await q<{ title: string; share_tenant: boolean }>(sql`select title, share_tenant from property.documents where subject_id = ${leaseId} and title like 'Signature certificate%'`);
    expect(cert!.share_tenant).toBe(true);

    let c = await moveInChecklist(db, tenantId, leaseId);
    expect(c.auto.find((x) => x.key === 'lease_signed')!.done).toBe(true);
    expect(c.auto.find((x) => x.key === 'disclosures')!.done).toBe(true);
    for (const i of c.items) await tickMoveInItem(db, tenantId, actor, leaseId, i.key, true);
    await expect(completeMoveIn(db, tenantId, actor, leaseId)).rejects.toThrow(/deposit/);
    await postCharge(db, tenantId, actor, { leaseId, code: 'rent', amountMinor: 180_000, dueOn: today });
    await recordManualReceipt(db, tenantId, actor, { leaseId, amountMinor: 360_000, method: 'transfer_in', idempotencyKey: `movein-${run}` });
    c = await moveInChecklist(db, tenantId, leaseId);
    expect(c.auto.filter((x) => !x.done).map((x) => x.key)).toEqual(['move_in_inspection', 'keys']);
    const insp = await startInspection(db, tenantId, actor, { leaseId, kind: 'move_in' });
    const got = (await getInspection(db, tenantId, insp))!;
    await saveInspection(db, tenantId, actor, insp, { areas: got.areas.map((x) => ({ area: x.area, condition: 'good' as const, note: null })), safety: got.safety.map((x) => ({ item: x.item, ok: true, note: null })) });
    await finalizeInspection(db, tenantId, actor, insp);
    await saveMoveInDetails(db, tenantId, actor, leaseId, { keysIssued: 2, accessCodes: 'Gate 4321', utilities: [{ service: 'Electric', provider: 'CPS Energy', inTenantName: true, account: null }] });
    c = await moveInChecklist(db, tenantId, leaseId);
    expect(c.accessCodes).toBe('Gate 4321');
    expect(c.auto.every((x) => x.done)).toBe(true);
    await completeMoveIn(db, tenantId, actor, leaseId);
    expect((await moveInChecklist(db, tenantId, leaseId)).completedAt).not.toBeNull();
  });
});
