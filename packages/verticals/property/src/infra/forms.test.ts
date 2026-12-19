/** The form library and Rent Hatch's own e-signature: fill, send, confirm by email code, sign in order, signed copies, checks. */
import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { PDFDocument, PDFTextField } from 'pdf-lib';
import { afterAll, describe, expect, it } from 'vitest';
import { customerSchema } from '@rental/kernel';
import { createCustomer, getFile, readFileBytes } from '@rental/platform';
import { withTenant } from '@rental/platform-db';
import { P } from '../domain/settings';
import { schema, setupWorkspace, testDb } from '../testing';
import { moveInChecklist } from './applications';
import { setPropertySetting } from './config';
import { listDocuments, uploadDocument } from './documents';
import {
  fillPdf, formTemplate, formValuesTx, markDocumentAsForm, readPdfFields, requiredForms, saveFloodAnswers, saveFormTemplate, uploadFormTemplate,
} from './forms';
import { leadFile } from './onboarding';
import { createOwnerLead } from './owner-leads';
import { createLease, createProperty, setupTrustAccounting } from './setup';
import {
  createPacket, declinePacket, ESIGN_CONSENT, packetDocumentFile, packetsFor, regulatorFormStatus, remindSigners, sendSigningCode, signerLink, signerView, signPacket, verifySignedCopy, verifySigningCode, voidPacket,
} from './signing';

const app = testDb(process.env.DATABASE_URL!, { max: 6 });
const owner = testDb(process.env.DATABASE_URL_OWNER!, { max: 1 });
const db = app.db;
const staff = { type: 'user' as const, userId: `fs-${randomUUID().slice(0, 8)}`, role: 'owner' };
const ip = '203.0.113.7';
const agent = 'vitest';

afterAll(async () => { await app.client.end(); await owner.client.end(); });

/** A small fillable form like the ones TREC and zipForm make. */
async function makeForm(fields: { text?: string[]; checks?: string[] } = {}) {
  const doc = await PDFDocument.create();
  const page = doc.addPage([612, 792]);
  page.drawText('Test form', { x: 50, y: 740, size: 18 });
  const form = doc.getForm();
  let y = 700;
  for (const name of fields.text ?? ['Tenant Name', 'Address of Property', 'Tenant Signature', 'Date']) {
    form.createTextField(name).addToPage(page, { x: 200, y, width: 300, height: 18 });
    y -= 30;
  }
  for (const name of fields.checks ?? ['Floodplain Yes', 'Floodplain No']) {
    form.createCheckBox(name).addToPage(page, { x: 200, y, width: 12, height: 12 });
    y -= 30;
  }
  return Buffer.from(await doc.save());
}
const pdf = (bytes: Buffer, filename = 'form.pdf') => ({ bytes, mime: 'application/pdf', filename });

async function workspace() {
  await owner.db.insert(schema.users).values({ id: staff.userId, name: 'Jordan Agent', email: `${staff.userId}@example.test` }).onConflictDoNothing();
  const tenantId = (await setupWorkspace(db, { userId: staff.userId }, { slug: `fs-${randomUUID().slice(0, 8)}`, name: 'Forms Realty' })).id;
  const bank = { institution: 'Bank', title: 'T', routingNumber: '111000025', accountNumber: '000123456' };
  await setupTrustAccounting(db, tenantId, staff, { trust: bank, operating: bank });
  const person = async (first: string, last = 'Tenant') => (await createCustomer(db, tenantId, staff, customerSchema.parse({ firstName: first, lastName: last, email: `${first}-${randomUUID().slice(0, 6)}@example.test`, address: { country: 'US' } }))).id;
  const ownerId = await person('Olga', 'Owner');
  const home = await createProperty(db, tenantId, staff, { code: 'ELM', name: 'Elm House', line1: '12 Elm St', city: 'San Antonio', region: 'TX', managementBp: 800, startsOn: '2020-01-01', owners: [{ partyId: ownerId, shareBp: 10_000 }] });
  const tenantParty = await person('Terry');
  const leaseId = await createLease(db, tenantId, staff, { unitId: home.unitId, tenantPartyId: tenantParty, startsOn: '2027-01-01', rentMinor: 180_000, chargePlacementFee: false });
  const messages = (type: string) => owner.client<{ to_address: string; fields: Record<string, string>; attachments: { fileId: string }[] | null }[]>`
    select to_address, meta->'fields' as fields, meta->'attachments' as attachments from messages where tenant_id = ${tenantId} and type = ${type} order by created_at`;
  const q = <T extends Record<string, unknown>>(query: ReturnType<typeof sql>) => withTenant(db, tenantId, async (tx) => Array.from(await tx.execute<T>(query)));
  return { tenantId, home, leaseId, tenantParty, messages, q };
}
const tokenOf = (link: string) => link.split('/').pop()!;

/** Confirm the email and sign, as the person holding the link. */
async function signAs(w: Awaited<ReturnType<typeof workspace>>, link: string, name: string) {
  const token = tokenOf(link);
  await sendSigningCode(db, token, ip, agent);
  const code = (await w.messages('prop_sign_code')).at(-1)!.fields['sign.code']!;
  await verifySigningCode(db, token, code, ip, agent);
  return signPacket(db, token, { name, consent: true, agree: true, ip, agent });
}
const acksOf = async (token: string) => (await signerView(db, token))!.disclosures.map((d) => `${d.id}:${d.version}`);

describe('the form library', () => {
  it('reads the fields, guesses what each fills with, and keeps the matching on a new version', async () => {
    const w = await workspace();
    const bytes = await makeForm();
    expect((await readPdfFields(bytes)).map((f) => `${f.name}:${f.type}`)).toEqual(['Tenant Name:text', 'Address of Property:text', 'Tenant Signature:text', 'Date:text', 'Floodplain Yes:check', 'Floodplain No:check']);
    await expect(uploadFormTemplate(db, w.tenantId, staff, { name: 'x', kind: 'lease', source: 'broker' }, { bytes: Buffer.from('hello'), mime: 'application/pdf', filename: 'x.pdf' })).rejects.toThrow(/as a PDF/);

    const id = await uploadFormTemplate(db, w.tenantId, staff, { name: 'ignored', kind: 'other', source: 'broker', catalogKey: 'trec_flood' }, pdf(bytes));
    const t = await formTemplate(db, w.tenantId, id);
    // A TREC form takes its name, number, date and step from the catalog.
    expect(t).toMatchObject({ name: "Landlord's Floodplain and Flood Notice", source: 'trec', formCode: '54-1', effectiveOn: '2025-11-26', requiredFor: 'lease', signerRoles: ['tenant'], outdated: false });
    expect(t.mapping).toEqual({ 'Tenant Name': 'tenant.name', 'Address of Property': 'property.full_address', 'Tenant Signature': 'sign.tenant.name', Date: 'today' });
    await expect(uploadFormTemplate(db, w.tenantId, staff, { name: 'x', kind: 'notice', source: 'trec', catalogKey: 'trec_flood' }, pdf(bytes))).rejects.toThrow(/already have/);

    // Tick-boxes only take yes/no data; a text field cannot be matched to a tick.
    await saveFormTemplate(db, w.tenantId, staff, id, { name: 'x', requiredFor: 'lease', signerRoles: ['tenant'],
      mapping: { ...t.mapping, 'Floodplain Yes': 'flood.in100yr:yes', 'Floodplain No': 'flood.in100yr:no', Date: 'flood.in100yr:yes' } });
    const saved = await formTemplate(db, w.tenantId, id);
    expect(saved.mapping).toMatchObject({ 'Floodplain Yes': 'flood.in100yr:yes', 'Floodplain No': 'flood.in100yr:no' });
    expect(saved.mapping.Date).toBeUndefined();

    const v2 = await uploadFormTemplate(db, w.tenantId, staff, { replaces: id, name: 'x', kind: 'notice', source: 'trec', catalogKey: 'trec_flood' }, pdf(await makeForm({ text: ['Tenant Name', 'New Field'] })));
    const after = await formTemplate(db, w.tenantId, v2);
    expect(after.familyId).toBe(t.familyId);
    expect(after.mapping['Tenant Name']).toBe('tenant.name');
    expect(after.history.map((h) => h.active)).toEqual([true, false]);
    await expect(saveFormTemplate(db, w.tenantId, staff, id, { name: 'x', requiredFor: null, signerRoles: [], mapping: {} })).rejects.toThrow(/newest version/);
    expect((await regulatorFormStatus(db, w.tenantId)).find((f) => f.key === 'trec_flood')!.status).toBe('current');
  });

  it('fills text and ticks from the lease and the flood answers', async () => {
    const w = await workspace();
    await saveFloodAnswers(db, w.tenantId, staff, w.home.propertyId, { in100yr: 'yes', in500yr: 'no', flooded5yrs: 'no', note: 'Back yard is low' });
    const { values } = await withTenant(db, w.tenantId, (tx) => formValuesTx(tx, w.tenantId, staff, { type: 'lease', id: w.leaseId }));
    expect(values).toMatchObject({ 'tenant.name': 'Terry Tenant', 'property.full_address': '12 Elm St, San Antonio, TX', 'lease.rent': '$1,800.00', 'lease.start': '01/01/2027',
      'owner.name': 'Olga Owner', 'broker.name': 'Forms Realty', 'flood.in100yr:yes': 'true', 'flood.in100yr:no': 'false', 'flood.note': 'Back yard is low' });
    const filled = await PDFDocument.load(await fillPdf(await makeForm(), { 'Tenant Name': 'tenant.name', 'Floodplain Yes': 'flood.in100yr:yes', 'Floodplain No': 'flood.in100yr:no' }, values, { flatten: false }));
    expect((filled.getForm().getField('Tenant Name') as PDFTextField).getText()).toBe('Terry Tenant');
    expect(filled.getForm().getCheckBox('Floodplain Yes').isChecked()).toBe(true);
    expect(filled.getForm().getCheckBox('Floodplain No').isChecked()).toBe(false);
  });
});

describe('signing a lease packet', () => {
  it('goes tenant first, then the agent; each confirms a code; the signed copy has the history and can be checked', async () => {
    const w = await workspace();
    await saveFloodAnswers(db, w.tenantId, staff, w.home.propertyId, { in100yr: 'no', in500yr: 'no', flooded5yrs: 'no' });
    const flood = await uploadFormTemplate(db, w.tenantId, staff, { name: 'x', kind: 'notice', source: 'trec', catalogKey: 'trec_flood' }, pdf(await makeForm()));
    const leaseForm = await uploadFormTemplate(db, w.tenantId, staff, { name: 'Residential Lease', kind: 'lease', source: 'association', requiredFor: 'lease', signerRoles: ['tenant', 'agent'] }, pdf(await makeForm({ text: ['Tenant Name', 'Monthly Rent'] })));
    expect((await requiredForms(db, w.tenantId, { type: 'lease', id: w.leaseId })).map((f) => f.status)).toEqual(['missing', 'missing']);
    await expect(createPacket(db, w.tenantId, staff, { subjectType: 'lease', subjectId: w.leaseId, templateIds: [leaseForm], agentSigns: false })).rejects.toThrow(/agent's signature/);

    const packetId = await createPacket(db, w.tenantId, staff, { subjectType: 'lease', subjectId: w.leaseId, templateIds: [leaseForm, flood] });
    // Only the tenant has a link so far; the agent signs after.
    const sent = await w.messages('prop_sign_packet');
    expect(sent).toHaveLength(1);
    expect(sent[0]!.fields['packet.documents']).toBe("Residential Lease; Landlord's Floodplain and Flood Notice");
    expect((await requiredForms(db, w.tenantId, { type: 'lease', id: w.leaseId })).map((f) => f.status)).toEqual(['sent', 'sent']);
    const token = tokenOf(sent[0]!.fields.sign_link!);
    const view = (await signerView(db, token))!;
    expect(view).toMatchObject({ name: 'Terry Tenant', role: 'tenant', status: 'sent', codeRequired: true, verified: false, consent: ESIGN_CONSENT });
    expect(view.others).toMatchObject([{ role: 'agent', status: 'waiting' }]);
    expect((await packetDocumentFile(db, token, view.documents[0]!.id))!.bytes.subarray(0, 5).toString()).toBe('%PDF-');

    // No code, no signature; a wrong code is counted; a second code within a minute is refused.
    await expect(signPacket(db, token, { name: 'Terry Tenant', consent: true, agree: true, ip, agent })).rejects.toThrow(/code from your email/);
    await sendSigningCode(db, token, ip, agent);
    await expect(sendSigningCode(db, token, ip, agent)).rejects.toThrow(/just sent/);
    const code = (await w.messages('prop_sign_code')).at(-1)!.fields['sign.code']!;
    await expect(verifySigningCode(db, token, code === '000000' ? '111111' : '000000', ip, agent)).rejects.toThrow(/not right/);
    await verifySigningCode(db, token, code, ip, agent);
    await expect(signPacket(db, token, { name: 'Somebody Else', consent: true, agree: true, ip, agent })).rejects.toThrow(/full name/);
    await expect(signPacket(db, token, { name: 'Terry Tenant', consent: false as unknown as true, agree: true, ip, agent })).rejects.toThrow(/electronically/);
    expect(view.disclosures.length).toBeGreaterThan(0); // the lease disclosures are ticked when signing
    await expect(signPacket(db, token, { name: 'Terry Tenant', consent: true, agree: true, ip, agent })).rejects.toThrow(/read and tick/);
    expect(await signPacket(db, token, { name: 'terry tenant', consent: true, agree: true, ip, agent, acknowledged: await acksOf(token) })).toEqual({ completed: false });
    await expect(signPacket(db, token, { name: 'Terry Tenant', consent: true, agree: true, ip, agent })).rejects.toThrow(/already signed/);

    const agentMail = (await w.messages('prop_sign_packet')).find((m) => m.to_address === `${staff.userId}@example.test`)!;
    expect(await signAs(w, agentMail.fields.sign_link!, 'Jordan Agent')).toEqual({ completed: true });

    const [packet] = await packetsFor(db, w.tenantId, { type: 'lease', id: w.leaseId });
    expect(packet).toMatchObject({ status: 'completed', signers: [{ role: 'tenant', status: 'signed', verified: true }, { role: 'agent', status: 'signed' }] });
    expect((await requiredForms(db, w.tenantId, { type: 'lease', id: w.leaseId })).map((f) => f.status)).toEqual(['signed', 'signed']);
    const auto = (await moveInChecklist(db, w.tenantId, w.leaseId)).auto;
    expect(auto.filter((i) => ['lease_signed', 'disclosures', 'lease_forms'].includes(i.key)).map((i) => [i.key, i.done])).toEqual([['lease_signed', true], ['lease_forms', true], ['disclosures', true]]);

    // The signed copies are on the lease, shared with the tenant, and emailed to both signers.
    const docs = (await listDocuments(db, w.tenantId, { subjectType: 'lease', subjectId: w.leaseId })).filter((d) => d.title.endsWith('(signed)'));
    expect(docs.map((d) => [d.title, d.shareTenant])).toEqual(expect.arrayContaining([['Residential Lease (signed)', true], ["Landlord's Floodplain and Flood Notice (signed)", true]]));
    const done = await w.messages('prop_sign_completed');
    expect(done.map((m) => m.to_address).sort()).toHaveLength(2);
    expect(done[0]!.attachments).toHaveLength(2);

    const leaseDoc = docs.find((d) => d.title.startsWith('Residential'))!;
    const bytes = (await readFileBytes((await getFile(db, w.tenantId, leaseDoc.fileId))!))!;
    const signed = await PDFDocument.load(bytes);
    expect(signed.getPageCount()).toBeGreaterThan(1); // the form, then the signature certificate
    expect(signed.getForm().getFields()).toHaveLength(0); // flattened: it cannot be edited
    expect(signed.getSubject()).toMatch(/Signed with Rent Hatch, SIGN-/);
    expect(await verifySignedCopy(db, bytes)).toMatchObject({ ok: true, business: 'Forms Realty', title: 'Residential Lease' });
    const changed = Buffer.concat([bytes, Buffer.from('\n% changed')]);
    expect(await verifySignedCopy(db, changed)).toEqual({ ok: false, reason: 'unknown' });

    const events = await w.q<{ event: string }>(sql`select event from property.packet_events where packet_id = ${packetId} order by at, id`);
    expect(events.map((e) => e.event)).toEqual(expect.arrayContaining(['created', 'sent', 'code_sent', 'code_failed', 'code_verified', 'consented', 'signed', 'completed']));
    await expect(w.q(sql`delete from property.packet_events where packet_id = ${packetId}`)).rejects.toThrow();
  });

  it('stops when a signer declines, can be cancelled, and reminds once', async () => {
    const w = await workspace();
    const form = await uploadFormTemplate(db, w.tenantId, staff, { name: 'Pet Addendum', kind: 'addendum', source: 'association', signerRoles: ['tenant'] }, pdf(await makeForm({ text: ['Tenant Name'] })));
    await createPacket(db, w.tenantId, staff, { subjectType: 'lease', subjectId: w.leaseId, templateIds: [form], agentSigns: false });
    const token = tokenOf((await w.messages('prop_sign_packet'))[0]!.fields.sign_link!);
    await declinePacket(db, token, 'No pets after all', ip, agent);
    expect((await packetsFor(db, w.tenantId, { type: 'lease', id: w.leaseId }))[0]).toMatchObject({ status: 'declined', signers: [{ status: 'declined', declineReason: 'No pets after all' }] });
    await expect(signPacket(db, token, { name: 'Terry Tenant', consent: true, agree: true, ip, agent })).rejects.toThrow();

    const second = await createPacket(db, w.tenantId, staff, { subjectType: 'lease', subjectId: w.leaseId, templateIds: [form], agentSigns: false });
    const signer = (await packetsFor(db, w.tenantId, { type: 'lease', id: w.leaseId }))[0]!.signers[0]!;
    expect(await signerLink(db, w.tenantId, staff, signer.id)).toMatch(/\/sign\/p\//);
    await setPropertySetting(db, w.tenantId, staff, P.signReminderDays.key, 1);
    const later = new Date(Date.now() + 2 * 86_400_000);
    expect(await remindSigners(db, w.tenantId)).toBe(0);
    expect(await remindSigners(db, w.tenantId, later)).toBe(1);
    expect(await remindSigners(db, w.tenantId, later)).toBe(0);
    await voidPacket(db, w.tenantId, staff, second, 'Wrong addendum');
    expect(await signerView(db, tokenOf((await w.messages('prop_sign_reminder'))[0]!.fields.sign_link!))).toBeNull();
  });

  it('counts a copy signed in zipForm, uploaded to the lease, as the form', async () => {
    const w = await workspace();
    const form = await uploadFormTemplate(db, w.tenantId, staff, { name: 'Residential Lease', kind: 'lease', source: 'association', requiredFor: 'lease', signerRoles: ['tenant', 'agent'] }, pdf(await makeForm()));
    const familyId = (await formTemplate(db, w.tenantId, form)).familyId;
    const docId = await uploadDocument(db, w.tenantId, staff, { subjectType: 'lease', subjectId: w.leaseId, kind: 'lease', title: 'Lease signed in zipForm' }, pdf(await makeForm(), 'signed.pdf'));
    await markDocumentAsForm(db, w.tenantId, staff, docId, familyId);
    expect(await requiredForms(db, w.tenantId, { type: 'lease', id: w.leaseId })).toMatchObject([{ status: 'uploaded', documentId: docId }]);
  });
});

describe('signing up an owner with their management agreement', () => {
  it('signs the owner up by itself and puts the signed copies on their home, where they see them', async () => {
    const w = await workspace();
    const iabs = await uploadFormTemplate(db, w.tenantId, staff, { name: 'x', kind: 'notice', source: 'trec', catalogKey: 'trec_iabs', signerRoles: ['owner'] }, pdf(await makeForm({ text: ['Broker Name', 'License No'] })));
    const agreement = await uploadFormTemplate(db, w.tenantId, staff, { name: 'Residential Property Management Agreement', kind: 'owner_agreement', source: 'association', requiredFor: 'owner', signerRoles: ['owner', 'agent'] },
      pdf(await makeForm({ text: ['Owner Name', 'Address of Property', 'Owner Signature'] })));
    await setPropertySetting(db, w.tenantId, staff, P.brokerLicense.key, '9001234');
    const leadId = await createOwnerLead(db, w.tenantId, staff, { name: 'Paula Pérez', email: `paula-${randomUUID().slice(0, 6)}@example.test`, phone: '210-555-0150', propertyAddress: '9 Agave Ct', setup: { name: 'Agave House', feeBp: 700, minimumMinor: 10_000, reserveMinor: 40_000 } });
    expect((await requiredForms(db, w.tenantId, { type: 'owner_lead', id: leadId })).map((f) => [f.name, f.status])).toEqual([['Information About Brokerage Services', 'missing'], ['Residential Property Management Agreement', 'missing']]);

    await createPacket(db, w.tenantId, staff, { subjectType: 'owner_lead', subjectId: leadId, templateIds: [iabs, agreement] });
    const ownerMail = (await w.messages('prop_sign_packet'))[0]!;
    expect(await signAs(w, ownerMail.fields.sign_link!, 'Paula Perez')).toEqual({ completed: false });
    expect((await leadFile(db, w.tenantId, leadId))!.stage).not.toBe('signed');
    const agentMail = (await w.messages('prop_sign_packet')).at(-1)!;
    expect(await signAs(w, agentMail.fields.sign_link!, 'Jordan Agent')).toEqual({ completed: true });

    const lead = (await leadFile(db, w.tenantId, leadId))!;
    expect(lead.stage).toBe('signed');
    const propertyId = lead.setup!.propertyId!;
    const onHome = (await listDocuments(db, w.tenantId, { subjectType: 'property', subjectId: propertyId })).filter((d) => d.title.endsWith('(signed)'));
    expect(onHome.map((d) => [d.title, d.shareOwner])).toEqual(expect.arrayContaining([['Residential Property Management Agreement (signed)', true], ['Information About Brokerage Services (signed)', true]]));
    const [given] = await w.q<{ given: boolean }>(sql`select iabs_given_at is not null as given from property.owner_leads where id = ${leadId}`);
    expect(given!.given).toBe(true);
  });
});
