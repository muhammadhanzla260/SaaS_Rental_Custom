/** The owner's proposal link: sign, decline, the steps signing sets off, the message queue and the hourly run. */
import { randomUUID } from 'node:crypto';
import { afterAll, describe, expect, it } from 'vitest';
import { customerSchema } from '@rental/kernel';
import { createCustomer } from '@rental/platform';
import { P } from '../domain/settings';
import { renderPropertyMessage } from '../domain/render';
import { schema, setupWorkspace, testDb } from '../testing';
import { runPropertyAutomation } from './automation';
import { listOwnerContributions } from './bills';
import { setPropertySetting } from './config';
import { dispatchPropertyMessages, type OutgoingMail, type Senders } from './dispatch';
import { listDocuments } from './documents';
import { decideRenewal, offerRenewal, tenantDecideRenewal, tenantRenewals } from './leasing';
import { leadFile, listChecklists, saveLeadContact, saveLeadDetails } from './onboarding';
import {
  declineOwnerAgreement, leadAgreement, markOwnerAgreementViewed, markOwnerLeadSigned, ownerAgreementDocument, ownerAgreementView, remindOwnerAgreements, sendOwnerAgreement, signOwnerAgreement,
} from './owner-agreements';
import { createOwnerLead, listOwnerLeads, moveOwnerLead } from './owner-leads';
import { createLease, setupTrustAccounting, unitOf } from './setup';

const app = testDb(process.env.DATABASE_URL!, { max: 6 });
const owner = testDb(process.env.DATABASE_URL_OWNER!, { max: 1 });
const db = app.db;
const jordan = { type: 'user' as const, userId: `oa-${randomUUID().slice(0, 8)}`, role: 'owner' };

afterAll(async () => { await app.client.end(); await owner.client.end(); });

/** Wording a lawyer approved (not the starting placeholder), and how to pay by check: both needed to send a proposal. */
export const APPROVED_WORDING = '1. What we do. We manage and lease the home named here. 2. Fees as in the fee schedule above. 3. Your money is held in trust.';

async function workspace(ready = true) {
  await owner.db.insert(schema.users).values({ id: jordan.userId, name: 'Jordan', email: `${jordan.userId}@example.test` }).onConflictDoNothing();
  const tenantId = (await setupWorkspace(db, { userId: jordan.userId }, { slug: `oa-${randomUUID().slice(0, 8)}`, name: 'Agreements' })).id;
  const bank = { institution: 'Bank', title: 'T', routingNumber: '111000025', accountNumber: '000123456' };
  await setupTrustAccounting(db, tenantId, jordan, { trust: bank, operating: bank });
  if (ready) {
    await setPropertySetting(db, tenantId, jordan, P.ownerAgreementText.key, APPROVED_WORDING);
    await setPropertySetting(db, tenantId, jordan, P.payInstructions.key, 'Make checks out to Agreements Trust. Mail to 1 Main St, San Antonio, TX 78205.');
  }
  const lead = (over: Partial<Parameters<typeof createOwnerLead>[3]> = {}) => createOwnerLead(db, tenantId, jordan, {
    name: 'Paula Pérez', email: `paula-${randomUUID().slice(0, 6)}@example.test`, phone: '210-555-0150', propertyAddress: '9 Agave Ct', setup: { name: 'Agave House', use: 'residential', feeBp: 700, minimumMinor: 10_000, reserveMinor: 40_000 }, ...over,
  });
  const messages = (type?: string) => owner.client<{ type: string; status: string; to_address: string; fields: Record<string, string> }[]>`
    select type, status, to_address, meta->'fields' as fields from messages where tenant_id = ${tenantId} and (${type ?? null}::text is null or type = ${type ?? null}) order by created_at`;
  const person = async (n: string) => (await createCustomer(db, tenantId, jordan, customerSchema.parse({ firstName: n, lastName: 'T', email: `${n}-${randomUUID().slice(0, 6)}@example.test`, address: { country: 'US' } }))).id;
  return { tenantId, lead, messages, person };
}
const tokenOf = (link: string) => link.split('/').pop()!;

describe('the owner signs from the link', () => {
  it('puts the owner and home on the books and does the next steps by itself', async () => {
    const w = await workspace();
    const id = await w.lead();
    await saveLeadDetails(db, w.tenantId, jordan, id, { makeReadyMinor: 50_000, makeReadyDays: 5 });
    const { link } = await sendOwnerAgreement(db, w.tenantId, jordan, id, { rentMinor: 180_000 });
    const token = tokenOf(link);
    expect((await leadFile(db, w.tenantId, id))!.stage).toBe('proposal');
    expect((await w.messages('prop_owner_agreement')).map((m) => m.fields.agreement_link)).toEqual([link]);
    expect((await leadAgreement(db, w.tenantId, id))).toMatchObject({ status: 'sent', link, viewedAt: null });

    const v = (await ownerAgreementView(db, token))!;
    expect(v.terms).toMatchObject({ feeBp: 700, proposal: { rentMinor: 180_000 } });
    expect(v.terms.proposal.fees[0]![1]).toBe('7% of rent collected');
    await markOwnerAgreementViewed(db, token);
    expect((await listOwnerLeads(db, w.tenantId)).find((l) => l.id === id)!.link).toBe('opened');
    expect((await ownerAgreementDocument(db, token))!.bytes.subarray(0, 5).toString()).toBe('%PDF-');

    // The lead is edited after sending: what was signed still counts.
    await saveLeadContact(db, w.tenantId, jordan, id, { name: 'Paula Pérez', email: v.terms.email, phone: '210-555-0150', propertyAddress: '9 Agave Ct', setup: { feeBp: 1_000 } });
    await expect(signOwnerAgreement(db, token, { name: 'Someone Else', agree: true, ip: null })).rejects.toThrow(/full name/);
    await expect(signOwnerAgreement(db, token, { name: 'Paula Perez', agree: false, ip: null })).rejects.toThrow(/Tick the box/);
    const both = await Promise.allSettled([signOwnerAgreement(db, token, { name: 'paula perez', agree: true, ip: '203.0.113.9' }), signOwnerAgreement(db, token, { name: 'Paula Perez', agree: true, ip: null })]);
    expect(both.filter((r) => r.status === 'fulfilled')).toHaveLength(1); // a double press signs once

    const l = (await leadFile(db, w.tenantId, id))!;
    expect(l).toMatchObject({ stage: 'signed' });
    const propertyId = l.setup!.propertyId!;
    const [terms] = await owner.client`select management_bp, minimum_minor::int, reserve_target_minor::int from property.management_agreements where property_id = ${propertyId}`;
    expect(terms).toMatchObject({ management_bp: 700, minimum_minor: 10_000, reserve_target_minor: 40_000 });
    const list = (await listChecklists(db, w.tenantId, 'owner_onboarding')).rows.find((c) => c.subject_id === propertyId)!;
    expect(list.items.filter((i) => i.done).map((i) => i.key)).toEqual(expect.arrayContaining(['consultation', 'make_ready', 'proposal', 'agreement']));
    expect((await listOwnerContributions(db, w.tenantId)).map((c) => [c.amount, c.status])).toEqual([['40000', 'requested']]);
    expect((await w.messages('prop_owner_welcome'))[0]!.fields.invite_link).toMatch(/\/owner-invite\//);
    expect((await w.messages('prop_owner_contribution'))).toHaveLength(1);
    expect((await w.messages('prop_deadline')).some((m) => /signed the management agreement/.test(m.fields['alert.what']!))).toBe(true);
    const docs = await listDocuments(db, w.tenantId, { subjectType: 'property', subjectId: propertyId });
    expect(docs.map((d) => [d.title, d.shareOwner]).sort()).toEqual([['Management agreement (signed)', true], ['Signature certificate, management agreement', true]]);
    expect((await ownerAgreementView(db, token))!.status).toBe('signed');
  });

  it('lets someone sign for a company when they give their title', async () => {
    const w = await workspace();
    const id = await w.lead({ name: 'Agave Holdings LLC' });
    const { link } = await sendOwnerAgreement(db, w.tenantId, jordan, id);
    await signOwnerAgreement(db, tokenOf(link), { name: 'Mona Manager', title: 'Managing member', agree: true, ip: null });
    expect(await leadAgreement(db, w.tenantId, id)).toMatchObject({ status: 'signed', signer: 'Mona Manager', signerTitle: 'Managing member', link: null });
  });
});

describe('the owner says no, and changes by hand', () => {
  it('declining marks the lead lost with the reason; reopening allows a new link', async () => {
    const w = await workspace();
    const id = await w.lead();
    const { link } = await sendOwnerAgreement(db, w.tenantId, jordan, id);
    await expect(declineOwnerAgreement(db, tokenOf(link), '')).rejects.toThrow(/why/);
    await declineOwnerAgreement(db, tokenOf(link), 'Fee is too high');
    expect((await listOwnerLeads(db, w.tenantId))[0]).toMatchObject({ stage: 'lost', lostReason: 'Said no online: Fee is too high', link: 'declined' });
    await expect(signOwnerAgreement(db, tokenOf(link), { name: 'Paula Perez', agree: true, ip: null })).rejects.toThrow(/already answered/);
    await expect(sendOwnerAgreement(db, w.tenantId, jordan, id)).rejects.toThrow(/Reopen/);
    await moveOwnerLead(db, w.tenantId, jordan, id, { stage: 'inquiry' });
    const again = await sendOwnerAgreement(db, w.tenantId, jordan, id);
    const newest = await sendOwnerAgreement(db, w.tenantId, jordan, id);
    expect(await ownerAgreementView(db, tokenOf(again.link))).toBeNull(); // replaced by the newest
    expect(await ownerAgreementView(db, tokenOf(newest.link))).not.toBeNull();
  });

  it('signing recorded by hand closes the link and does the same next steps, once', async () => {
    const w = await workspace();
    const id = await w.lead();
    const { link } = await sendOwnerAgreement(db, w.tenantId, jordan, id);
    await markOwnerLeadSigned(db, w.tenantId, jordan, id);
    expect(await ownerAgreementView(db, tokenOf(link))).toBeNull();
    expect((await listChecklists(db, w.tenantId, 'owner_onboarding')).rows).toHaveLength(1);
    expect(await listOwnerContributions(db, w.tenantId)).toHaveLength(1);
    await expect(markOwnerLeadSigned(db, w.tenantId, jordan, id)).rejects.toThrow(/already signed/);
    expect(await listOwnerContributions(db, w.tenantId)).toHaveLength(1);
  });

  it('with the next steps switched off, signing only records the owner and home', async () => {
    const w = await workspace();
    await setPropertySetting(db, w.tenantId, jordan, P.signedNextSteps.key, false);
    const id = await w.lead();
    const { propertyId } = await markOwnerLeadSigned(db, w.tenantId, jordan, id);
    expect(propertyId).toBeTruthy();
    expect((await listChecklists(db, w.tenantId, 'owner_onboarding')).rows).toHaveLength(0);
    expect(await w.messages()).toHaveLength(0);
  });

  it('refuses to send without an email, a street or a usable phone; bad and other links show nothing', async () => {
    const w = await workspace();
    await expect(sendOwnerAgreement(db, w.tenantId, jordan, await w.lead({ email: undefined }))).rejects.toThrow(/email/);
    await expect(sendOwnerAgreement(db, w.tenantId, jordan, await w.lead({ propertyAddress: undefined }))).rejects.toThrow(/street/);
    await expect(sendOwnerAgreement(db, w.tenantId, jordan, await w.lead({ phone: '12' }))).rejects.toThrow(/Contact and property/);
    for (const t of ['x', 'a'.repeat(32), "' or 1=1 --"]) expect(await ownerAgreementView(db, t)).toBeNull();
    const other = await workspace();
    await expect(sendOwnerAgreement(db, other.tenantId, jordan, await w.lead())).rejects.toThrow(/not found/i);
  });

  it('sends the IABS link and records it as given only when the workspace has one', async () => {
    const w = await workspace();
    const a = await w.lead();
    await sendOwnerAgreement(db, w.tenantId, jordan, a);
    expect((await leadFile(db, w.tenantId, a))!.iabsGivenAt).toBeNull();
    await setPropertySetting(db, w.tenantId, jordan, P.iabsUrl.key, 'https://example.test/iabs.pdf');
    await sendOwnerAgreement(db, w.tenantId, jordan, a);
    expect((await leadFile(db, w.tenantId, a))!.iabsGivenAt).not.toBeNull();
    expect((await w.messages('prop_owner_agreement'))[1]!.fields['iabs.text']).toContain('https://example.test/iabs.pdf');
  });
});

describe('what must be ready before a proposal goes out (PR 27 QA)', () => {
  it('refuses the starting placeholder wording, and money the owner could not send', async () => {
    const w = await workspace(false);
    const id = await w.lead();
    await expect(sendOwnerAgreement(db, w.tenantId, jordan, id)).rejects.toThrow(/still has its starting wording/);
    await setPropertySetting(db, w.tenantId, jordan, P.ownerAgreementText.key, APPROVED_WORDING);
    // No online payment connected and no check or transfer details: the owner could not pay the reserve.
    await expect(sendOwnerAgreement(db, w.tenantId, jordan, id)).rejects.toThrow(/how to pay the repair reserve/);
    await setPropertySetting(db, w.tenantId, jordan, P.payInstructions.key, 'Make checks out to Agreements Trust.');
    const { link } = await sendOwnerAgreement(db, w.tenantId, jordan, id);
    expect(link).toContain('/proposal/');
    expect((await w.messages('prop_owner_agreement'))).toHaveLength(1);
  });
});

describe('reminders, the hourly run and sending', () => {
  it('reminds after 3 and 10 days, once each, and never after the link expired', async () => {
    const w = await workspace();
    const { id: agreement } = await sendOwnerAgreement(db, w.tenantId, jordan, await w.lead());
    const age = (days: number) => owner.client`update property.owner_agreements set created_at = now() - make_interval(days => ${days}) where id = ${agreement}`;
    expect(await remindOwnerAgreements(db, w.tenantId)).toBe(0);
    await age(4);
    expect([await remindOwnerAgreements(db, w.tenantId), await remindOwnerAgreements(db, w.tenantId)]).toEqual([1, 0]);
    await age(11);
    expect([await remindOwnerAgreements(db, w.tenantId), await remindOwnerAgreements(db, w.tenantId)]).toEqual([1, 0]);
  });

  it('bills rent once however often it runs, and charges late fees only when the workspace chose that', async () => {
    const w = await workspace();
    const { propertyId } = await markOwnerLeadSigned(db, w.tenantId, jordan, await w.lead());
    const tenant = await w.person('Terry');
    const [d] = await owner.client<{ start: string; first: string; month_day: number }[]>`select (date_trunc('month', current_date) - interval '2 months')::date::text as start, date_trunc('month', current_date)::date::text as first, extract(day from current_date)::int as month_day`;
    await createLease(db, w.tenantId, jordan, { unitId: await unitOf(db, w.tenantId, propertyId!), tenantPartyId: tenant, startsOn: d!.start, rentMinor: 150_000, chargePlacementFee: false });
    await setPropertySetting(db, w.tenantId, jordan, P.lateFeeMinor.key, 5_000);
    const count = async (code: string) => (await owner.client<{ n: number }[]>`select count(*)::int as n from property.charges where tenant_id = ${w.tenantId} and code = ${code} and due_on <= ${d!.first}`)[0]!.n;
    await runPropertyAutomation(db, w.tenantId);
    const billed = await count('rent');
    expect(billed).toBeGreaterThan(0);
    await runPropertyAutomation(db, w.tenantId);
    expect(await count('rent')).toBe(billed);
    expect(await count('late_fee')).toBe(0);
    await setPropertySetting(db, w.tenantId, jordan, P.lateFeeAuto.key, true);
    await runPropertyAutomation(db, w.tenantId);
    await runPropertyAutomation(db, w.tenantId);
    if (d!.month_day > 8) expect(await count('late_fee')).toBe(1); // past any default grace days
  });

  it('sends each message once, tries again after a failure, and keeps a copy of what was sent', async () => {
    const w = await workspace();
    await sendOwnerAgreement(db, w.tenantId, jordan, await w.lead());
    const sent: OutgoingMail[] = [];
    let fail = true;
    const senders: Senders = { mail: async (_a, m) => { if (fail) throw new Error('mail server down'); sent.push(m); return { ref: 'r1' }; }, sms: async () => ({ ref: 's1' }) };
    expect(await dispatchPropertyMessages(owner.db, db, senders, { tenantId: w.tenantId })).toEqual({ retrying: 1 });
    expect(await dispatchPropertyMessages(owner.db, db, senders, { tenantId: w.tenantId })).toEqual({}); // waits before trying again
    fail = false;
    await owner.client`update messages set scheduled_for = now() where tenant_id = ${w.tenantId}`;
    const runs = await Promise.all([dispatchPropertyMessages(owner.db, db, senders, { tenantId: w.tenantId }), dispatchPropertyMessages(owner.db, db, senders, { tenantId: w.tenantId })]);
    expect(runs.reduce((n, r) => n + (r.sent ?? 0), 0)).toBe(1);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.subject).toBe('Your management proposal for 9 Agave Ct');
    const [row] = await owner.client`select status, subject, html, last_error from messages where tenant_id = ${w.tenantId}`;
    expect(row).toMatchObject({ status: 'sent', subject: sent[0]!.subject, last_error: null });
    expect(row!.html).toContain('Read and sign');
  });

  it('fills every field and escapes what people typed', () => {
    const r = renderPropertyMessage('prop_owner_agreement', 'email', { 'customer.first_name': '<b>Al</b>', 'property.name': '1 & 2 Elm', agreement_link: 'https://x.test/proposal/abc', 'sign.days': '14' }, 'M&G')!;
    expect(r.html).toContain('&lt;b&gt;Al&lt;/b&gt;');
    expect(r.html).not.toMatch(/\{[a-z_.]+\}|<b>/);
    expect(r.text).toContain('https://x.test/proposal/abc');
    expect(r.text).toContain('or call us.');
    expect(renderPropertyMessage('unknown', 'email', {}, 'M&G')).toBeNull();
  });
});

describe('the tenant answers a renewal', () => {
  it('accepts once, in their own portal only', async () => {
    const w = await workspace();
    const { propertyId } = await markOwnerLeadSigned(db, w.tenantId, jordan, await w.lead());
    const [rita, other] = [await w.person('Rita'), await w.person('Otto')];
    const [d] = await owner.client<{ start: string; end: string }[]>`select (current_date - 300)::text as start, (current_date + 50)::text as end`;
    const leaseId = await createLease(db, w.tenantId, jordan, { unitId: await unitOf(db, w.tenantId, propertyId!), tenantPartyId: rita, startsOn: d!.start, termEndsOn: d!.end, rentMinor: 150_000, chargePlacementFee: false });
    await offerRenewal(db, w.tenantId, jordan, { leaseId: typeof leaseId === 'string' ? leaseId : (leaseId as { id: string }).id, rentMinor: 155_000 });
    const [offer] = await tenantRenewals(db, w.tenantId, rita);
    expect(offer).toMatchObject({ rent: '155000' });
    expect(await tenantRenewals(db, w.tenantId, other)).toHaveLength(0);
    await expect(tenantDecideRenewal(db, w.tenantId, other, offer!.id, 'accepted')).rejects.toThrow(/not found/i);
    await tenantDecideRenewal(db, w.tenantId, rita, offer!.id, 'accepted');
    expect(await tenantRenewals(db, w.tenantId, rita)).toHaveLength(0);
    await expect(decideRenewal(db, w.tenantId, jordan, offer!.id, 'declined')).rejects.toThrow(/already answered/);
    expect((await w.messages('prop_deadline')).some((m) => /accepted the renewal/.test(m.fields['alert.what']!))).toBe(true);
  });
});
