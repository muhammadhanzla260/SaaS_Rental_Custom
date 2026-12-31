/** The form library and Rent Hatch's own e-signature: fill, send, confirm by email code, sign in order, signed copies, checks. */
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { decodePDFRawStream, degrees, PDFArray, PDFDocument, PDFRawStream, PDFTextField } from 'pdf-lib';
import { afterAll, describe, expect, it } from 'vitest';
import { customerSchema } from '@rental/kernel';
import { createCustomer, getFile, readFileBytes } from '@rental/platform';
import { withTenant } from '@rental/platform-db';
import { cleanFormEdits, formEditsFrom, formFitsSubject, initialsOf, signingWhatsappText, UPLOAD_PART_BYTES, whatsappLink, whatsappNumber } from '../domain/forms';
import { P } from '../domain/settings';
import { schema, setupWorkspace, testDb } from '../testing';
import { listDisclosures, moveInChecklist, publicListing, publicListings, saveDisclosure, saveListing, setListingStatus, submitApplication } from './applications';
import { setPropertySetting } from './config';
import { listDocuments, uploadDocument } from './documents';
import {
  associationAccess, associationFormStatus, fillPdf, formTemplate, boxesVersion, formValuesTx, markDocumentAsForm, previewForm, printForm, printForms, subjectUse, readPdfFields, requiredForms, saveFloodAnswers, saveFormBoxes, saveFormTemplate, uploadFormTemplate,
} from './forms';
import { leadFile, saveLeadContact } from './onboarding';
import { joinUploadParts, purgeUploadParts, storeUploadPart } from './upload-parts';
import { markOwnerLeadSigned, ownerAgreementView, sendOwnerAgreement, signOwnerAgreement } from './owner-agreements';
import { createOwnerLead, setLeadUse } from './owner-leads';
import { createLease, createProperty, savePropertyFormDetails, setupTrustAccounting } from './setup';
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
  const slug = `fs-${randomUUID().slice(0, 8)}`;
  const tenantId = (await setupWorkspace(db, { userId: staff.userId }, { slug, name: 'Forms Realty' })).id;
  // A member brokerage: Texas REALTORS forms are switched on (only Rent Hatch can, as the database owner).
  await owner.client`insert into property.association_access (tenant_id, association, member_id, board, granted_by) values (${tenantId}, 'texas_realtors', 'NRDS-TEST', 'SABOR', 'vitest')`;
  const bank = { institution: 'Bank', title: 'T', routingNumber: '111000025', accountNumber: '000123456' };
  await setupTrustAccounting(db, tenantId, staff, { trust: bank, operating: bank });
  const person = async (first: string, last = 'Tenant') => (await createCustomer(db, tenantId, staff, customerSchema.parse({ firstName: first, lastName: last, email: `${first}-${randomUUID().slice(0, 6)}@example.test`, address: { country: 'US' } }))).id;
  const ownerId = await person('Olga', 'Owner');
  const home = await createProperty(db, tenantId, staff, { code: 'ELM', name: 'Elm House', line1: '12 Elm St', city: 'San Antonio', region: 'TX', managementBp: 800, startsOn: '2020-01-01', owners: [{ partyId: ownerId, shareBp: 10_000 }] });
  const tenantParty = await person('Terry');
  const leaseId = await createLease(db, tenantId, staff, { unitId: home.unitId, tenantPartyId: tenantParty, startsOn: '2027-01-01', rentMinor: 180_000, chargePlacementFee: false });
  for (const x of (await listDisclosures(db, tenantId)).filter((x) => x.stage === 'lease' && x.active)) {
    await saveDisclosure(db, tenantId, staff, { id: x.id, stage: 'lease', title: x.title, body: x.body.replace(/\s*\[Placeholder wording[^\]]*\]/, ''), active: true });
  }
  const messages = (type: string) => owner.client<{ to_address: string; fields: Record<string, string>; attachments: { fileId: string }[] | null }[]>`
    select to_address, meta->'fields' as fields, meta->'attachments' as attachments from messages where tenant_id = ${tenantId} and type = ${type} order by created_at`;
  const q = <T extends Record<string, unknown>>(query: ReturnType<typeof sql>) => withTenant(db, tenantId, async (tx) => Array.from(await tx.execute<T>(query)));
  return { tenantId, slug, home, leaseId, tenantParty, ownerId, messages, q };
}
const tokenOf = (link: string) => link.split('/').pop()!;

const FLOOD_BOXES = ['100yr Yes', '100yr No', '500yr Yes', '500yr No', 'Flooded Yes', 'Flooded No'];
const FLOOD_MAP: Record<string, string> = {
  '100yr Yes': 'flood.in100yr:yes', '100yr No': 'flood.in100yr:no', '500yr Yes': 'flood.in500yr:yes', '500yr No': 'flood.in500yr:no', 'Flooded Yes': 'flood.flooded5yrs:yes', 'Flooded No': 'flood.flooded5yrs:no',
};
/** TREC's flood notice (54-1) uploaded, its tick boxes matched to the flood answers and saved. */
async function floodNotice(w: { tenantId: string }) {
  const id = await uploadFormTemplate(db, w.tenantId, staff, { name: 'x', kind: 'notice', source: 'trec', catalogKey: 'trec_flood', formCode: '54-1' }, pdf(await makeForm({ text: ['Tenant Name', 'Address of Property'], checks: FLOOD_BOXES })));
  const t = await formTemplate(db, w.tenantId, id);
  await saveFormTemplate(db, w.tenantId, staff, id, { name: t.name, requiredFor: t.requiredFor, signerRoles: t.signerRoles, mapping: { ...t.mapping, ...FLOOD_MAP } });
  return id;
}

/** A person looks at the guessed matches and saves them, as on the form's page. */
async function checked(w: { tenantId: string }, id: string) {
  const t = await formTemplate(db, w.tenantId, id);
  await saveFormTemplate(db, w.tenantId, staff, id, { name: t.name, requiredFor: t.requiredFor, signerRoles: t.signerRoles, mapping: t.mapping });
  return id;
}

/** Confirm the email and sign, as the person holding the link. */
async function signAs(w: Awaited<ReturnType<typeof workspace>>, link: string, name: string) {
  const token = tokenOf(link);
  await sendSigningCode(db, token, ip, agent);
  const code = (await w.messages('prop_sign_code')).at(-1)!.fields['sign.code']!;
  browser = (await verifySigningCode(db, token, code, ip, agent)).browser;
  return signPacket(db, token, { name, consent: true, agree: true, ip, agent, browser });
}
/** The secret this test's browser got when it last confirmed a code. */
let browser: string | undefined;
const acksOf = async (token: string) => (await signerView(db, token))!.disclosures.map((d) => `${d.id}:${d.version}`);

describe('the form library', () => {
  it('reads the fields, guesses what each fills with, and keeps the matching on a new version', async () => {
    const w = await workspace();
    const bytes = await makeForm();
    expect((await readPdfFields(bytes)).map((f) => `${f.name}:${f.type}`)).toEqual(['Tenant Name:text', 'Address of Property:text', 'Tenant Signature:text', 'Date:text', 'Floodplain Yes:check', 'Floodplain No:check']);
    await expect(uploadFormTemplate(db, w.tenantId, staff, { name: 'x', kind: 'lease', source: 'broker' }, { bytes: Buffer.from('hello'), mime: 'application/pdf', filename: 'x.pdf' })).rejects.toThrow(/as a PDF/);

    const id = await uploadFormTemplate(db, w.tenantId, staff, { name: 'ignored', kind: 'other', source: 'broker', catalogKey: 'trec_flood', formCode: '54-1' }, pdf(bytes));
    const t = await formTemplate(db, w.tenantId, id);
    // A TREC form takes its name, number, date and step from the catalog.
    expect(t).toMatchObject({ name: "Landlord's Floodplain and Flood Notice", source: 'trec', formCode: '54-1', effectiveOn: '2025-11-26', requiredFor: 'lease', signerRoles: ['tenant'], outdated: false });
    expect(t.mapping).toEqual({ 'Tenant Name': 'tenant.name', 'Address of Property': 'property.full_address', 'Tenant Signature': 'sign.tenant.name', Date: 'today' });
    await expect(uploadFormTemplate(db, w.tenantId, staff, { name: 'x', kind: 'notice', source: 'trec', catalogKey: 'trec_flood', formCode: '54-1' }, pdf(bytes))).rejects.toThrow(/already have/);

    // Tick-boxes only take yes/no data; a text field cannot be matched to a tick.
    await saveFormTemplate(db, w.tenantId, staff, id, { name: 'x', requiredFor: 'lease', signerRoles: ['tenant'],
      mapping: { ...t.mapping, 'Floodplain Yes': 'flood.in100yr:yes', 'Floodplain No': 'flood.in100yr:no', Date: 'flood.in100yr:yes' } });
    const saved = await formTemplate(db, w.tenantId, id);
    expect(saved.mapping).toMatchObject({ 'Floodplain Yes': 'flood.in100yr:yes', 'Floodplain No': 'flood.in100yr:no' });
    expect(saved.mapping.Date).toBeUndefined();

    const v2 = await uploadFormTemplate(db, w.tenantId, staff, { replaces: id, name: 'x', kind: 'notice', source: 'trec', catalogKey: 'trec_flood', formCode: '54-1' }, pdf(await makeForm({ text: ['Tenant Name', 'New Field'] })));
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
    const flood = await floodNotice(w);
    const leaseForm = await checked(w, await uploadFormTemplate(db, w.tenantId, staff, { name: 'Residential Lease', kind: 'lease', source: 'association', requiredFor: 'lease', signerRoles: ['tenant', 'agent'] }, pdf(await makeForm({ text: ['Tenant Name', 'Monthly Rent'] }))));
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
    await expect(signPacket(db, token, { name: 'Terry Tenant', consent: true, agree: true, ip, agent, browser })).rejects.toThrow(/code from your email/);
    await sendSigningCode(db, token, ip, agent);
    await expect(sendSigningCode(db, token, ip, agent)).rejects.toThrow(/just sent/);
    const code = (await w.messages('prop_sign_code')).at(-1)!.fields['sign.code']!;
    await expect(verifySigningCode(db, token, code === '000000' ? '111111' : '000000', ip, agent)).rejects.toThrow(/not right/);
    browser = (await verifySigningCode(db, token, code, ip, agent)).browser;
    // The confirmation holds in this browser only (QA DR-10): the same link in another browser asks for a code again.
    expect((await signerView(db, token, browser))!.verified).toBe(true);
    expect((await signerView(db, token, 'another-browser'))!.verified).toBe(false);
    expect((await signerView(db, token))!.verified).toBe(false);
    await expect(signPacket(db, token, { name: 'Terry Tenant', consent: true, agree: true, ip, agent, browser: 'another-browser', acknowledged: await acksOf(token) })).rejects.toThrow(/in this browser/);
    expect(JSON.stringify(await signerView(db, token, browser))).not.toContain('verified_browser');
    await expect(signPacket(db, token, { name: 'Somebody Else', consent: true, agree: true, ip, agent, browser })).rejects.toThrow(/full name/);
    await expect(signPacket(db, token, { name: 'Terry Tenant', consent: false as unknown as true, agree: true, ip, agent, browser })).rejects.toThrow(/electronically/);
    expect(view.disclosures.length).toBeGreaterThan(0); // the lease disclosures are ticked when signing
    await expect(signPacket(db, token, { name: 'Terry Tenant', consent: true, agree: true, ip, agent, browser })).rejects.toThrow(/read and tick/);
    expect(await signPacket(db, token, { name: 'terry tenant', consent: true, agree: true, ip, agent, browser, acknowledged: await acksOf(token) })).toEqual({ completed: false });
    await expect(signPacket(db, token, { name: 'Terry Tenant', consent: true, agree: true, ip, agent, browser })).rejects.toThrow(/already signed/);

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
    const form = await checked(w, await uploadFormTemplate(db, w.tenantId, staff, { name: 'Pet Addendum', kind: 'addendum', source: 'association', signerRoles: ['tenant'] }, pdf(await makeForm({ text: ['Tenant Name'] }))));
    await createPacket(db, w.tenantId, staff, { subjectType: 'lease', subjectId: w.leaseId, templateIds: [form], agentSigns: false });
    const token = tokenOf((await w.messages('prop_sign_packet'))[0]!.fields.sign_link!);
    await declinePacket(db, token, 'No pets after all', ip, agent);
    expect((await packetsFor(db, w.tenantId, { type: 'lease', id: w.leaseId }))[0]).toMatchObject({ status: 'declined', signers: [{ status: 'declined', declineReason: 'No pets after all' }] });
    await expect(signPacket(db, token, { name: 'Terry Tenant', consent: true, agree: true, ip, agent, browser })).rejects.toThrow();

    const second = await createPacket(db, w.tenantId, staff, { subjectType: 'lease', subjectId: w.leaseId, templateIds: [form], agentSigns: false });
    // A double click (or a second send) while it is out is refused, not a second copy to sign (QA QM-F-13).
    await expect(createPacket(db, w.tenantId, staff, { subjectType: 'lease', subjectId: w.leaseId, templateIds: [form], agentSigns: false })).rejects.toThrow(/already out for signing/);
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
    const iabs = await checked(w, await uploadFormTemplate(db, w.tenantId, staff, { name: 'x', kind: 'notice', source: 'trec', catalogKey: 'trec_iabs', formCode: 'IABS 1-2', signerRoles: ['owner'] }, pdf(await makeForm({ text: ['Broker Name', 'License No'] }))));
    const agreement = await checked(w, await uploadFormTemplate(db, w.tenantId, staff, { name: 'Residential Property Management Agreement', kind: 'owner_agreement', source: 'association', requiredFor: 'owner', signerRoles: ['owner', 'agent'] },
      pdf(await makeForm({ text: ['Owner Name', 'Address of Property', 'Owner Signature'] }))));
    await setPropertySetting(db, w.tenantId, staff, P.brokerLicense.key, '9001234');
    const leadId = await createOwnerLead(db, w.tenantId, staff, { name: 'Paula Pérez', email: `paula-${randomUUID().slice(0, 6)}@example.test`, phone: '210-555-0150', propertyAddress: '9 Agave Ct', setup: { name: 'Agave House', use: 'residential', feeBp: 700, minimumMinor: 10_000, reserveMinor: 40_000 } });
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

describe('what the QA review found (PR forms)', () => {
  const lease = (w: Awaited<ReturnType<typeof workspace>>, templateIds: string[], agentSigns = false) => createPacket(db, w.tenantId, staff, { subjectType: 'lease', subjectId: w.leaseId, templateIds, agentSigns });

  it('sends only forms a person checked, never a blank flood notice, and refuses an older TREC form (QM-F-03, 06, 07)', async () => {
    const w = await workspace();
    await expect(uploadFormTemplate(db, w.tenantId, staff, { name: 'x', kind: 'notice', source: 'trec', catalogKey: 'trec_flood' }, pdf(await makeForm()))).rejects.toThrow(/form number printed/);
    await expect(uploadFormTemplate(db, w.tenantId, staff, { name: 'x', kind: 'notice', source: 'trec', catalogKey: 'trec_flood', formCode: '54-0' }, pdf(await makeForm()))).rejects.toThrow(/current form is 54-1/);
    const boxes = pdf(await makeForm({ text: ['Tenant Name', 'Address of Property'], checks: FLOOD_BOXES }));
    const flood = await uploadFormTemplate(db, w.tenantId, staff, { name: 'x', kind: 'notice', source: 'trec', catalogKey: 'trec_flood', formCode: 'TREC No. 54 1' }, boxes);
    expect((await formTemplate(db, w.tenantId, flood)).reviewed).toBe(false);
    await expect(lease(w, [flood])).rejects.toThrow(/Check what each field/);
    const t = await formTemplate(db, w.tenantId, flood);
    // Saved as checked, but only one question matched: still refused, it would go out half ticked (QA DR-F-01).
    await saveFormTemplate(db, w.tenantId, staff, flood, { name: t.name, requiredFor: 'lease', signerRoles: ['tenant'], mapping: { ...t.mapping, '100yr Yes': 'flood.in100yr:yes', '100yr No': 'flood.in100yr:no' } });
    await expect(lease(w, [flood])).rejects.toThrow(/tick boxes/);
    await saveFormTemplate(db, w.tenantId, staff, flood, { name: t.name, requiredFor: 'lease', signerRoles: ['tenant'], mapping: { ...t.mapping, '100yr Yes': 'flood.in100yr:yes', '500yr Yes': 'flood.in500yr:yes', 'Flooded Yes': 'flood.flooded5yrs:yes' } });
    await expect(lease(w, [flood])).rejects.toThrow(/all six tick boxes/); // a "No" answer would go out with nothing ticked (QA AM-R2-01)
    await saveFormTemplate(db, w.tenantId, staff, flood, { name: t.name, requiredFor: 'lease', signerRoles: ['tenant'], mapping: { ...t.mapping, ...FLOOD_MAP } });
    await expect(lease(w, [flood])).rejects.toThrow(/flood answers/);
    await saveFloodAnswers(db, w.tenantId, staff, w.home.propertyId, { in100yr: 'no', in500yr: 'no', flooded5yrs: 'no' });
    await lease(w, [flood]);
    // A new version with only the fields already checked stays checked; a new field needs a look.
    const same = await uploadFormTemplate(db, w.tenantId, staff, { replaces: flood, name: 'x', kind: 'notice', source: 'trec', catalogKey: 'trec_flood', formCode: '54-1' }, boxes);
    expect((await formTemplate(db, w.tenantId, same)).reviewed).toBe(true);
    const more = await uploadFormTemplate(db, w.tenantId, staff, { replaces: same, name: 'x', kind: 'notice', source: 'trec', catalogKey: 'trec_flood', formCode: '54-1' }, pdf(await makeForm({ text: ['Tenant Name', 'Pet Rent'] })));
    expect((await formTemplate(db, w.tenantId, more)).reviewed).toBe(false);
  });

  it('never leaves a field quietly blank or a copy editable: letters it cannot print are named (QM-F-02)', async () => {
    const form = await makeForm({ text: ['Tenant Name'], checks: [] });
    for (const name of ['Nguyễn Văn An', 'Łukasz Nowak', 'محمد', 'Ana 🙂']) {
      await expect(fillPdf(form, { 'Tenant Name': 'tenant.name' }, { 'tenant.name': name }, { flatten: true, title: 'Lease' })).rejects.toThrow(/cannot print/);
    }
    // Latin-1 accents and curly apostrophes are fine, and the copy is locked.
    const ok = await PDFDocument.load(await fillPdf(form, { 'Tenant Name': 'tenant.name' }, { 'tenant.name': 'José O’Brien-Müller' }, { flatten: true }));
    expect(ok.getForm().getFields()).toHaveLength(0);

    const w = await workspace();
    const addendum = await checked(w, await uploadFormTemplate(db, w.tenantId, staff, { name: 'Pet Addendum', kind: 'addendum', source: 'association', signerRoles: ['tenant'] }, pdf(form)));
    await w.q(sql`update public.customers set first_name = 'Łukasz' where id = ${w.tenantParty}`);
    await expect(lease(w, [addendum])).rejects.toThrow(/“Łukasz Tenant” \(Tenant's name\) has “Ł”|cannot print/);
    await w.q(sql`update public.customers set first_name = 'Lukasz' where id = ${w.tenantParty}`);
    await lease(w, [addendum]);
    const link = (await w.messages('prop_sign_packet'))[0]!.fields.sign_link!;
    const token = tokenOf(link);
    await sendSigningCode(db, token, ip, agent);
    browser = (await verifySigningCode(db, token, (await w.messages('prop_sign_code')).at(-1)!.fields['sign.code']!, ip, agent)).browser;
    await expect(signPacket(db, token, { name: 'Łukasz Tenant', consent: true, agree: true, ip, agent, browser, acknowledged: await acksOf(token) })).rejects.toThrow(/cannot be printed/);
    expect(await signPacket(db, token, { name: 'Lukasz Tenant', consent: true, agree: true, ip, agent, browser, acknowledged: await acksOf(token) })).toEqual({ completed: true });
  });

  it('makes the signed copy from the matching sent, and keeps signatures and signed copies as they were made (QM-F-05, 10)', async () => {
    const w = await workspace();
    const form = await checked(w, await uploadFormTemplate(db, w.tenantId, staff, { name: 'Pet Addendum', kind: 'addendum', source: 'association', signerRoles: ['tenant'] }, pdf(await makeForm({ text: ['Tenant Name'], checks: [] }))));
    const packetId = await lease(w, [form]);
    // The broker changes the matching after sending: the packet keeps what was sent.
    await saveFormTemplate(db, w.tenantId, staff, form, { name: 'Pet Addendum', requiredFor: null, signerRoles: ['tenant'], mapping: {} });
    const [doc] = await w.q<{ mapping: Record<string, string> }>(sql`select mapping from property.packet_documents where packet_id = ${packetId}`);
    expect(doc!.mapping).toEqual({ 'Tenant Name': 'tenant.name' });
    const token = tokenOf((await w.messages('prop_sign_packet'))[0]!.fields.sign_link!);
    await sendSigningCode(db, token, ip, agent);
    browser = (await verifySigningCode(db, token, (await w.messages('prop_sign_code')).at(-1)!.fields['sign.code']!, ip, agent)).browser;
    expect(await signPacket(db, token, { name: 'Terry Tenant', consent: true, agree: true, ip, agent, browser, acknowledged: await acksOf(token) })).toEqual({ completed: true });

    const why = (p: Promise<unknown>) => p.then(() => 'changed', (e: Error & { cause?: Error }) => `${e.message} ${e.cause?.message ?? ''}`);
    expect(await why(w.q(sql`update property.packet_signers set signature_text = 'Someone Else' where packet_id = ${packetId}`))).toMatch(/SIGNATURE_FIXED/);
    expect(await why(w.q(sql`update property.packet_signers set signed_at = now() - interval '1 day' where packet_id = ${packetId}`))).toMatch(/SIGNATURE_FIXED/);
    expect(await why(w.q(sql`update property.packet_documents set signed_sha256 = 'x' where packet_id = ${packetId}`))).toMatch(/SIGNED_COPY_FIXED/);
    // Not even the database owner can rewrite them.
    expect(await why(owner.client`update property.packet_signers set signature_text = 'Someone Else' where packet_id = ${packetId}`)).toMatch(/SIGNATURE_FIXED/);
  });

  it('rests a link after ten wrong codes in an hour, even across new codes (QM-F-09)', async () => {
    const w = await workspace();
    const form = await checked(w, await uploadFormTemplate(db, w.tenantId, staff, { name: 'Pet Addendum', kind: 'addendum', source: 'association', signerRoles: ['tenant'] }, pdf(await makeForm({ text: ['Tenant Name'], checks: [] }))));
    const packetId = await lease(w, [form]);
    const token = tokenOf((await w.messages('prop_sign_packet'))[0]!.fields.sign_link!);
    const wrong = async (code: string) => verifySigningCode(db, token, code === '000000' ? '111111' : '000000', ip, agent);
    for (let round = 0; round < 2; round++) {
      // A new code may be asked for once the last one is a minute old.
      await owner.client`update property.packet_signers set code_expires = now() - interval '1 minute' where packet_id = ${packetId}`;
      await sendSigningCode(db, token, ip, agent);
      const code = (await w.messages('prop_sign_code')).at(-1)!.fields['sign.code']!;
      for (let i = 0; i < 5; i++) await expect(wrong(code)).rejects.toThrow(/not right/);
    }
    // Ten wrong in the hour: even the right code waits now.
    const last = (await w.messages('prop_sign_code')).at(-1)!.fields['sign.code']!;
    await expect(verifySigningCode(db, token, last, ip, agent)).rejects.toThrow(/rests for an hour/);
    await owner.client`update property.packet_signers set code_expires = now() - interval '1 minute' where packet_id = ${packetId}`;
    await expect(sendSigningCode(db, token, ip, agent)).rejects.toThrow(/rests for an hour/);
  });

  it('counts the lease signed only when a lease was signed (QM-F-04)', async () => {
    const w = await workspace();
    await saveFloodAnswers(db, w.tenantId, staff, w.home.propertyId, { in100yr: 'no', in500yr: 'no', flooded5yrs: 'no' });
    const flood = await floodNotice(w);
    await lease(w, [flood]);
    const token = tokenOf((await w.messages('prop_sign_packet'))[0]!.fields.sign_link!);
    await sendSigningCode(db, token, ip, agent);
    browser = (await verifySigningCode(db, token, (await w.messages('prop_sign_code')).at(-1)!.fields['sign.code']!, ip, agent)).browser;
    expect(await signPacket(db, token, { name: 'Terry Tenant', consent: true, agree: true, ip, agent, browser, acknowledged: await acksOf(token) })).toEqual({ completed: true });
    const signedOf = async () => (await moveInChecklist(db, w.tenantId, w.leaseId)).auto.find((i) => i.key === 'lease_signed')!.done;
    expect(await signedOf()).toBe(false);
    const leaseForm = await checked(w, await uploadFormTemplate(db, w.tenantId, staff, { name: 'Residential Lease', kind: 'lease', source: 'association', signerRoles: ['tenant'] }, pdf(await makeForm({ text: ['Tenant Name'], checks: [] }))));
    const docId = await uploadDocument(db, w.tenantId, staff, { subjectType: 'lease', subjectId: w.leaseId, kind: 'lease', title: 'Lease signed in zipForm' }, pdf(await makeForm(), 'signed.pdf'));
    await markDocumentAsForm(db, w.tenantId, staff, docId, (await formTemplate(db, w.tenantId, leaseForm)).familyId);
    expect(await signedOf()).toBe(true);
  });

  it('signs an owner up only when every form required for it is done (QM-F-01)', async () => {
    const w = await workspace();
    const iabs = await checked(w, await uploadFormTemplate(db, w.tenantId, staff, { name: 'x', kind: 'notice', source: 'trec', catalogKey: 'trec_iabs', formCode: 'IABS 1-2', signerRoles: ['owner'] }, pdf(await makeForm({ text: ['Broker Name'], checks: [] }))));
    const agreement = await checked(w, await uploadFormTemplate(db, w.tenantId, staff, { name: 'Management Agreement', kind: 'owner_agreement', source: 'association', requiredFor: 'owner', signerRoles: ['owner'] },
      pdf(await makeForm({ text: ['Owner Name'], checks: [] }))));
    const leadId = await createOwnerLead(db, w.tenantId, staff, { name: 'Omar Owens', email: `omar-${randomUUID().slice(0, 6)}@example.test`, phone: '210-555-0151', propertyAddress: '3 Oak Ln', setup: { name: 'Oak House', use: 'residential' } });
    await expect(markOwnerLeadSigned(db, w.tenantId, staff, leadId)).rejects.toThrow(/Still to sign: Information About Brokerage Services, Management Agreement/);

    // The agreement alone: signed, but the IABS is still required, so the owner waits and the team is told.
    await createPacket(db, w.tenantId, staff, { subjectType: 'owner_lead', subjectId: leadId, templateIds: [agreement], agentSigns: false });
    expect(await signAs(w, (await w.messages('prop_sign_packet')).at(-1)!.fields.sign_link!, 'Omar Owens')).toEqual({ completed: true });
    expect((await leadFile(db, w.tenantId, leadId))!.stage).not.toBe('signed');
    expect(await owner.client`select 1 from messages where tenant_id = ${w.tenantId} and meta->'fields'->>'alert.what' like ${'%Omar Owens signed the management agreement but is not signed up yet%'}`).not.toHaveLength(0);

    // The IABS later: now everything is done, and the owner is signed up by itself.
    await createPacket(db, w.tenantId, staff, { subjectType: 'owner_lead', subjectId: leadId, templateIds: [iabs], agentSigns: false });
    expect(await signAs(w, (await w.messages('prop_sign_packet')).at(-1)!.fields.sign_link!, 'Omar Owens')).toEqual({ completed: true });
    expect((await leadFile(db, w.tenantId, leadId))!.stage).toBe('signed');
  });
});

describe('what the QA testers found (PR forms, second round)', () => {
  it('guesses signatures, brokerage contacts and only the monthly rent (AM-01)', async () => {
    const { guessMapping } = await import('../domain/forms');
    expect(['Owner Signature', 'Landlord Signature Date', 'Broker Email', 'Broker Phone', 'Pet Rent', 'Late Fee Rent', 'Monthly Rent', 'Rental Property Address', 'Tenant Initials', 'Rent Due Date', 'Rent Increase Date', 'Owner Date'].map(guessMapping))
      .toEqual(['sign.owner.name', 'sign.owner.date', 'broker.email', 'broker.phone', null, null, 'lease.rent', 'property.full_address', 'sign.tenant.name', null, null, null]);
  });

  it('refuses a value longer than its box instead of cutting it (JG-F-06)', async () => {
    const doc = await PDFDocument.create();
    doc.getForm().createTextField('Tenant Name').addToPage(doc.addPage(), { x: 50, y: 700, width: 200, height: 18 });
    doc.getForm().getTextField('Tenant Name').setMaxLength(5);
    await expect(fillPdf(Buffer.from(await doc.save()), { 'Tenant Name': 'tenant.name' }, { 'tenant.name': 'Terry Tenant' }, { flatten: true })).rejects.toThrow(/longer than the field/);
  });

  it('sends lease papers the landlord signs to the owner too, and nothing a missing signer would sign (JG-F-01)', async () => {
    const w = await workspace();
    const lease = await checked(w, await uploadFormTemplate(db, w.tenantId, staff, { name: 'Residential Lease', kind: 'lease', source: 'association', signerRoles: ['tenant', 'owner'] }, pdf(await makeForm({ text: ['Tenant Name', 'Landlord Signature'], checks: [] }))));
    const packetId = await createPacket(db, w.tenantId, staff, { subjectType: 'lease', subjectId: w.leaseId, templateIds: [lease], agentSigns: false });
    const [packet] = await packetsFor(db, w.tenantId, { type: 'lease', id: w.leaseId });
    expect(packet!.signers.map((s) => [s.role, s.name])).toEqual([['tenant', 'Terry Tenant'], ['owner', 'Olga Owner']]);
    await voidPacket(db, w.tenantId, staff, packetId, 'Test done');
    const ownerOnly = await checked(w, await uploadFormTemplate(db, w.tenantId, staff, { name: 'Owner Notice', kind: 'notice', source: 'broker', signerRoles: ['tenant'] }, pdf(await makeForm({ text: ['Owner Name'], checks: [] }))));
    const leadId = await createOwnerLead(db, w.tenantId, staff, { name: 'Ned Owner', email: `ned-${randomUUID().slice(0, 6)}@example.test`, phone: '210-555-0152', propertyAddress: '5 Elm Ct', setup: { use: 'residential' } });
    await expect(createPacket(db, w.tenantId, staff, { subjectType: 'owner_lead', subjectId: leadId, templateIds: [ownerOnly], agentSigns: false })).rejects.toThrow(/does not sign an owner's papers/);
  });

  it('refuses lease papers while the disclosures have their starting wording, and a document that is not a readable PDF (DR-F-02, 03)', async () => {
    const w = await workspace();
    const form = await checked(w, await uploadFormTemplate(db, w.tenantId, staff, { name: 'Pet Addendum', kind: 'addendum', source: 'association', signerRoles: ['tenant'] }, pdf(await makeForm({ text: ['Tenant Name'], checks: [] }))));
    const [d] = (await listDisclosures(db, w.tenantId)).filter((x) => x.stage === 'lease' && x.active);
    await saveDisclosure(db, w.tenantId, staff, { id: d!.id, stage: 'lease', title: d!.title, body: `${d!.body}\n\n[Placeholder wording: have Texas counsel review before use.]`, active: true });
    await expect(createPacket(db, w.tenantId, staff, { subjectType: 'lease', subjectId: w.leaseId, templateIds: [form], agentSigns: false })).rejects.toThrow(/starting wording/);
    await saveDisclosure(db, w.tenantId, staff, { id: d!.id, stage: 'lease', title: d!.title, body: d!.body, active: true });
    const junk = await uploadDocument(db, w.tenantId, staff, { subjectType: 'lease', subjectId: w.leaseId, kind: 'lease', title: 'Not really a PDF' }, { bytes: Buffer.from('%PDF-1.4\nnot a pdf at all'), mime: 'application/pdf', filename: 'junk.pdf' });
    await expect(createPacket(db, w.tenantId, staff, { subjectType: 'lease', subjectId: w.leaseId, documentIds: [junk], agentSigns: false })).rejects.toThrow(/could not be read as a PDF/);
  });

  it('keeps a finished packet finished (JG-F-02)', async () => {
    const w = await workspace();
    const form = await checked(w, await uploadFormTemplate(db, w.tenantId, staff, { name: 'Pet Addendum', kind: 'addendum', source: 'association', signerRoles: ['tenant'] }, pdf(await makeForm({ text: ['Tenant Name'], checks: [] }))));
    const packetId = await createPacket(db, w.tenantId, staff, { subjectType: 'lease', subjectId: w.leaseId, templateIds: [form], agentSigns: false });
    await voidPacket(db, w.tenantId, staff, packetId, 'Wrong form');
    const why = (p: Promise<unknown>) => p.then(() => 'changed', (e: Error & { cause?: Error }) => `${e.message} ${e.cause?.message ?? ''}`);
    expect(await why(w.q(sql`update property.signing_packets set status = 'sent' where id = ${packetId}`))).toMatch(/PACKET_FINAL/);
  });

  it('signs an owner up from the proposal only when the other required forms are done (JG-F-03)', async () => {
    const w = await workspace();
    await setPropertySetting(db, w.tenantId, staff, P.ownerAgreementText.key, 'The final management agreement wording, approved by counsel for this test.');
    await setPropertySetting(db, w.tenantId, staff, P.payInstructions.key, 'Mail a check to 1 Main St.');
    const leadId = await createOwnerLead(db, w.tenantId, staff, { name: 'Pia Owner', email: `pia-${randomUUID().slice(0, 6)}@example.test`, phone: '210-555-0153', propertyAddress: '7 Pecan Way', setup: { name: 'Pecan House', use: 'residential' } });
    const { link } = await sendOwnerAgreement(db, w.tenantId, staff, leadId, { rentMinor: 180_000 });
    // A form made required after the proposal went out.
    await checked(w, await uploadFormTemplate(db, w.tenantId, staff, { name: 'x', kind: 'notice', source: 'trec', catalogKey: 'trec_iabs', formCode: 'IABS 1-2', signerRoles: ['owner'] }, pdf(await makeForm({ text: ['Broker Name'], checks: [] }))));
    await signOwnerAgreement(db, tokenOf(link), { name: 'Pia Owner', agree: true, ip: null });
    expect((await leadFile(db, w.tenantId, leadId))!.stage).not.toBe('signed');
    expect(await owner.client`select 1 from messages where tenant_id = ${w.tenantId} and meta->'fields'->>'alert.what' like ${'%Pia Owner signed the management agreement but is not signed up yet%'}`).not.toHaveLength(0);
    // One notice, not a second one saying it is all done (QA AM-R2-02); the owner is not promised an account email (AM-R2-03).
    expect(await owner.client`select 1 from messages where tenant_id = ${w.tenantId} and meta->'fields'->>'alert.what' like ${'%signed the management agreement for%'}`).toHaveLength(0);
    expect((await ownerAgreementView(db, tokenOf(link)))!.signedUp).toBe(false);
    const still = (await requiredForms(db, w.tenantId, { type: 'owner_lead', id: leadId })).filter((f) => f.status === 'missing');
    expect(still.map((f) => f.name)).toEqual(['Information About Brokerage Services']);
    await expect(markOwnerLeadSigned(db, w.tenantId, staff, leadId)).rejects.toThrow(/Still to sign: Information About Brokerage Services\./);
    // The IABS signed elsewhere: the owner can be signed up, and the agreement signed earlier goes with the home, shared with them (QA QM-FINAL-01).
    const docId = await uploadDocument(db, w.tenantId, staff, { subjectType: 'owner_lead', subjectId: leadId, kind: 'agreement', title: 'IABS signed on paper' }, pdf(await makeForm(), 'iabs.pdf'));
    const iabs = (await requiredForms(db, w.tenantId, { type: 'owner_lead', id: leadId })).find((f) => f.status === 'missing')!;
    await markDocumentAsForm(db, w.tenantId, staff, docId, iabs.familyId);
    await markOwnerLeadSigned(db, w.tenantId, staff, leadId);
    const lead = (await leadFile(db, w.tenantId, leadId))!;
    expect(lead.stage).toBe('signed');
    const onHome = await w.q<{ title: string; share_owner: boolean }>(sql`select d.title, d.share_owner from property.documents d join property.owner_leads o on (o.property_setup->>'propertyId')::uuid = d.subject_id
      where o.id = ${leadId} and d.subject_type = 'property' order by d.title`);
    expect(onHome.map((d) => d.title)).toEqual(expect.arrayContaining(['Management agreement (signed)', 'IABS signed on paper']));
    expect(onHome.every((d) => d.share_owner)).toBe(true);
  });
});

/** Save boxes as the editor does: with the version of the boxes the page was opened on (now, unless given). */
async function saveBoxesNow(w: { tenantId: string }, id: string, boxes: Parameters<typeof saveFormBoxes>[4], version?: string) {
  const t = await formTemplate(db, w.tenantId, id);
  return saveFormBoxes(db, w.tenantId, staff, id, boxes, version ?? boxesVersion(t.fields, t.mapping));
}

/** A flat PDF, as zipForm exports it: words on the page and no fill-in fields. */
async function flatForm(pages = 2) {
  const doc = await PDFDocument.create();
  for (let i = 0; i < pages; i++) doc.addPage([612, 792]).drawText(`RESIDENTIAL LEASE page ${i + 1}  Tenant: ________`, { x: 50, y: 700, size: 11 });
  return Buffer.from(await doc.save());
}
/** The text drawn on a page (pdf-lib writes Helvetica text as hex strings). */
async function pageText(bytes: Buffer, page = 0) {
  const doc = await PDFDocument.load(bytes);
  const node = doc.getPages()[page]!.node;
  const contents = node.Contents();
  const streams = contents instanceof PDFArray ? contents.asArray().map((r) => doc.context.lookup(r)) : [contents];
  const raw = streams.map((x) => (x instanceof PDFRawStream ? Buffer.from(decodePDFRawStream(x).decode()).toString('latin1') : '')).join('\n');
  return [...raw.matchAll(/<([0-9A-Fa-f]+)>\s*Tj/g)].map((m) => Buffer.from(m[1]!, 'hex').toString('latin1')).join(' | ');
}
const box = (id: string, page: number, x: number, y: number, fills: string, type: 'text' | 'check' = 'text') => ({ id, page, x, y, w: type === 'check' ? 10 : 200, h: type === 'check' ? 10 : 14, type, fills });

describe('Texas REALTORS forms and boxes on flat PDFs', () => {
  it('is for member brokerages only: refused, then allowed once Rent Hatch switches it on, and off again', async () => {
    const w = await workspace();
    await owner.client`update property.association_access set revoked_at = now() where tenant_id = ${w.tenantId}`;
    expect(await associationAccess(db, w.tenantId)).toBeNull();
    await expect(uploadFormTemplate(db, w.tenantId, staff, { kind: 'lease', source: 'broker', catalogKey: 'txr_2001' }, pdf(await flatForm()))).rejects.toThrow(/members only/);
    await expect(uploadFormTemplate(db, w.tenantId, staff, { name: 'Lease', kind: 'lease', source: 'association' }, pdf(await flatForm()))).rejects.toThrow(/members only/);
    // The app cannot switch itself on, and the database refuses an association form without it.
    await expect(w.q(sql`insert into property.association_access (tenant_id, association, member_id, granted_by) values (${w.tenantId}, 'texas_realtors', 'x', 'me')`)).rejects.toThrow();
    await expect(w.q(sql`update property.association_access set revoked_at = null`)).rejects.toThrow();
    await expect(owner.client`insert into property.form_templates (tenant_id, family_id, name, kind, source, file_id, file_sha256, created_by)
      values (${w.tenantId}, gen_random_uuid(), 'Sneaky', 'lease', 'association', gen_random_uuid(), 'x', 'me')`).rejects.toThrow(/not switched on/);

    await owner.client`update property.association_access set revoked_at = null where tenant_id = ${w.tenantId}`;
    expect(await associationAccess(db, w.tenantId)).toMatchObject({ memberId: 'NRDS-TEST', board: 'SABOR' });
    const id = await uploadFormTemplate(db, w.tenantId, staff, { kind: 'other', source: 'broker', catalogKey: 'txr_2001', effectiveOn: '2026-01-01' }, pdf(await flatForm()));
    // It takes its name, kind, number, step and signers from the list; a flat PDF waits for its boxes.
    expect(await formTemplate(db, w.tenantId, id)).toMatchObject({ name: 'Residential Lease', kind: 'lease', source: 'association', formCode: 'TXR-2001', requiredFor: 'lease', signerRoles: ['tenant', 'agent'], fields: [], reviewed: true }); // a flat PDF can be sent as it is (QA DR-03)
    await expect(uploadFormTemplate(db, w.tenantId, staff, { kind: 'lease', source: 'association', catalogKey: 'txr_2001' }, pdf(await flatForm()))).rejects.toThrow(/already have/);
    const status = await associationFormStatus(db, w.tenantId);
    expect(status).toHaveLength(8);
    expect(status.find((f) => f.key === 'txr_2001')).toMatchObject({ templateId: id, ready: false });

    await saveBoxesNow(w, id, [box('a1', 0, 100, 600, 'tenant.name')]);
    expect((await printForm(db, w.tenantId, staff, id, { type: 'lease', id: w.leaseId })).bytes.subarray(0, 5).toString()).toBe('%PDF-');
    // Switched off: what was added cannot be printed or sent any more.
    await owner.client`update property.association_access set revoked_at = now() where tenant_id = ${w.tenantId}`;
    await expect(printForm(db, w.tenantId, staff, id, { type: 'lease', id: w.leaseId })).rejects.toThrow(/switched off/);
    await expect(createPacket(db, w.tenantId, staff, { subjectType: 'lease', subjectId: w.leaseId, templateIds: [id] })).rejects.toThrow(/switched off/);
  });

  it('writes each box on its page: data, the same words every time, a tick, and the initials when signed', async () => {
    const w = await workspace();
    const id = await uploadFormTemplate(db, w.tenantId, staff, { kind: 'lease', source: 'association', catalogKey: 'txr_2001' }, pdf(await flatForm(2)));
    await expect(saveBoxesNow(w, id, [box('a1', 5, 10, 10, 'tenant.name')])).rejects.toThrow(/page 6/);
    await expect(saveBoxesNow(w, id, [box('a1', 0, 10, 10, 'lease.rent', 'check')])).rejects.toThrow(/tick box/);
    await expect(saveBoxesNow(w, id, [box('a1', 0, 10, 10, 'made.up')])).rejects.toThrow(/does not know/);
    await saveBoxesNow(w, id, [
      box('t1', 0, 100, 600, 'tenant.name'), box('r1', 0, 100, 580, 'lease.rent'), box('f1', 0, 100, 560, 'fixed:Pets: none allowed'),
      box('c1', 0, 100, 540, 'fixed.check', 'check'), box('i1', 0, 380, 40, 'sign.tenant.initials'), box('i2', 1, 380, 40, 'sign.tenant.initials'), box('b1', 1, 100, 500, ''),
    ]);
    const t = await formTemplate(db, w.tenantId, id);
    expect(t.reviewed).toBe(true);
    expect(t.fields).toHaveLength(7);
    expect(Object.keys(t.mapping)).toHaveLength(6); // the blank box is kept, matched to nothing

    // Saving the settings keeps the boxes' matches.
    await saveFormTemplate(db, w.tenantId, staff, id, { name: t.name, requiredFor: 'lease', signerRoles: ['tenant'], mapping: {} });
    expect(Object.keys((await formTemplate(db, w.tenantId, id)).mapping)).toHaveLength(6);

    const printed = await printForm(db, w.tenantId, staff, id, { type: 'lease', id: w.leaseId });
    expect(printed.filename).toMatch(/^Residential Lease - /);
    const text = await pageText(printed.bytes);
    expect(text).toContain('Terry Tenant');
    expect(text).toContain('$1,800.00');
    expect(text).toContain('Pets: none allowed');
    expect(text).toContain('X');
    expect(text).not.toContain('TT'); // initials only once signed

    // A value too wide for its box is refused, never cut.
    await saveBoxesNow(w, id, [{ ...box('t1', 0, 100, 600, 'property.full_address'), w: 20 }]);
    await expect(printForm(db, w.tenantId, staff, id, { type: 'lease', id: w.leaseId })).rejects.toThrow(/does not fit/);
    await saveBoxesNow(w, id, [box('t1', 0, 100, 600, 'tenant.name'), box('i1', 0, 380, 40, 'sign.tenant.initials'), box('i2', 1, 380, 40, 'sign.tenant.initials')]);

    // Signed online: the tenant's initials go on every page of the signed copy.
    await createPacket(db, w.tenantId, staff, { subjectType: 'lease', subjectId: w.leaseId, templateIds: [id], agentSigns: false });
    const link = (await w.messages('prop_sign_packet')).at(-1)!.fields.sign_link!;
    const token = tokenOf(link);
    await sendSigningCode(db, token, ip, agent);
    browser = (await verifySigningCode(db, token, (await w.messages('prop_sign_code')).at(-1)!.fields['sign.code']!, ip, agent)).browser;
    expect(await signPacket(db, token, { name: 'Terry Tenant', consent: true, agree: true, ip, agent, browser, acknowledged: await acksOf(token) })).toEqual({ completed: true });
    const signedDoc = (await listDocuments(db, w.tenantId, { subjectType: 'lease', subjectId: w.leaseId })).find((d) => d.title === 'Residential Lease (signed)')!;
    const bytes = (await readFileBytes((await getFile(db, w.tenantId, signedDoc.fileId))!))!;
    expect(await pageText(bytes, 0)).toContain('TT');
    expect(await pageText(bytes, 1)).toContain('TT');
    expect(await pageText(bytes, 0)).toContain('Terry Tenant');
  });

  it('keeps the boxes on a new version, and asks to check them again when the pages changed', async () => {
    const w = await workspace();
    const id = await uploadFormTemplate(db, w.tenantId, staff, { kind: 'lease', source: 'association', catalogKey: 'txr_2001' }, pdf(await flatForm(2)));
    await saveBoxesNow(w, id, [box('t1', 0, 100, 600, 'tenant.name')]);
    const same = await uploadFormTemplate(db, w.tenantId, staff, { replaces: id, kind: 'lease', source: 'association', catalogKey: 'txr_2001' }, pdf(await flatForm(2)));
    expect(await formTemplate(db, w.tenantId, same)).toMatchObject({ reviewed: true, mapping: { [Object.keys((await formTemplate(db, w.tenantId, id)).mapping)[0]!]: 'tenant.name' } });
    const moved = await uploadFormTemplate(db, w.tenantId, staff, { replaces: same, kind: 'lease', source: 'association', catalogKey: 'txr_2001' }, pdf(await flatForm(3)));
    expect(await formTemplate(db, w.tenantId, moved)).toMatchObject({ reviewed: false });
    expect((await formTemplate(db, w.tenantId, moved)).fields).toHaveLength(1);
  });
});

/** Sign as the person with the newest signing link sent to this address. */
async function signNewest(w: Awaited<ReturnType<typeof workspace>>, to: string, name: string) {
  const link = (await w.messages('prop_sign_packet')).filter((m) => m.to_address.toLowerCase() === to.toLowerCase()).at(-1)!.fields.sign_link!;
  return signAs(w, link, name);
}
const ownerEmail = async (w: Awaited<ReturnType<typeof workspace>>) => (await w.q<{ email: string }>(sql`select email::text as email from public.customers where id = ${w.ownerId}`))[0]!.email;

describe('forms at every step with owners and tenants', () => {
  it('fills the application form from what the applicant wrote, sends it to them, and keeps the signed copy with the application', async () => {
    const w = await workspace();
    const listing = await saveListing(db, w.tenantId, staff, { unitId: w.home.unitId, headline: 'Elm House', rentMinor: 150_000, depositMinor: 150_000, applicationFeeMinor: 0 });
    await setPropertySetting(db, w.tenantId, staff, P.requireOnboardingApproval.key, false);
    await setListingStatus(db, w.tenantId, staff, listing, 'published');
    const listingSlug = (await publicListings(db, w.slug))!.listings[0]!.slug;
    const pub = (await publicListing(db, w.slug, listingSlug))!;
    const email = `ana-${randomUUID().slice(0, 6)}@example.test`;
    const applied = await submitApplication(db, w.slug, listingSlug, {
      firstName: 'Ana', lastName: 'Applicant', email, phone: '210-555-0199', currentAddress: '9 Oak St, San Antonio', monthlyIncomeMinor: 600_000, employer: 'HEB', occupants: 2, pets: 'One cat',
      moveInOn: '2027-03-01', acknowledged: pub.disclosures.map((d) => d.id), screeningConsent: true,
    }, ip);
    const subject = { type: 'application' as const, id: applied.id };
    const { values } = await withTenant(db, w.tenantId, (tx) => formValuesTx(tx, w.tenantId, staff, subject));
    expect(values).toMatchObject({ 'applicant.name': 'Ana Applicant', 'applicant.employer': 'HEB', 'applicant.occupants': '2', 'applicant.pets': 'One cat', 'applicant.monthly_income': '$6,000.00',
      'applicant.move_in': '03/01/2027', 'tenant.name': 'Ana Applicant', 'lease.rent': '$1,500.00', 'property.address': '12 Elm St' });

    const form = await uploadFormTemplate(db, w.tenantId, staff, { kind: 'application', source: 'association', catalogKey: 'txr_2003' }, pdf(await flatForm(1)));
    expect(await formTemplate(db, w.tenantId, form)).toMatchObject({ name: 'Residential Lease Application', signerRoles: ['tenant'], requiredFor: null });
    await saveBoxesNow(w, form, [box('n', 0, 50, 600, 'applicant.name'), box('e', 0, 50, 580, 'applicant.employer'), box('s', 0, 50, 100, 'sign.tenant.name')]);
    const printed = await pageText((await printForm(db, w.tenantId, staff, form, subject)).bytes);
    expect(printed).toContain('Ana Applicant');
    expect(printed).toContain('HEB');

    await createPacket(db, w.tenantId, staff, { subjectType: 'application', subjectId: applied.id, templateIds: [form], agentSigns: false });
    expect(await signNewest(w, email, 'Ana Applicant')).toEqual({ completed: true });
    const docs = await listDocuments(db, w.tenantId, { subjectType: 'application', subjectId: applied.id });
    expect(docs.map((d) => [d.title, d.shareOwner, d.shareTenant])).toEqual([['Residential Lease Application (signed)', false, false]]);
    expect(await pageText((await readFileBytes((await getFile(db, w.tenantId, docs[0]!.fileId))!))!)).toContain('Ana Applicant');
  });

  it('asks for the condition form at move-in, not with the lease papers', async () => {
    const w = await workspace();
    const form = await uploadFormTemplate(db, w.tenantId, staff, { kind: 'other', source: 'association', catalogKey: 'tar_2006' }, pdf(await flatForm(1)));
    expect((await formTemplate(db, w.tenantId, form)).requiredFor).toBe('move_in');
    await saveBoxesNow(w, form, [box('n', 0, 50, 600, 'tenant.name')]);
    expect(await requiredForms(db, w.tenantId, { type: 'lease', id: w.leaseId })).toEqual([]);
    expect((await requiredForms(db, w.tenantId, { type: 'lease', id: w.leaseId }, { stage: 'move_in' })).map((f) => [f.name, f.status])).toEqual([['Residential Lease Inventory and Condition Form', 'missing']]);
    const item = async () => (await moveInChecklist(db, w.tenantId, w.leaseId)).auto.find((i) => i.key === 'move_in_forms');
    expect(await item()).toMatchObject({ done: false });
    expect((await item())!.label).toContain('Residential Lease Inventory and Condition Form');
    await createPacket(db, w.tenantId, staff, { subjectType: 'lease', subjectId: w.leaseId, templateIds: [form], agentSigns: false });
    const tenantEmail = (await w.q<{ email: string }>(sql`select email::text as email from public.customers where id = ${w.tenantParty}`))[0]!.email;
    const link = (await w.messages('prop_sign_packet')).filter((m) => m.to_address.toLowerCase() === tenantEmail.toLowerCase()).at(-1)!.fields.sign_link!;
    const token = tokenOf(link);
    await sendSigningCode(db, token, ip, agent);
    browser = (await verifySigningCode(db, token, (await w.messages('prop_sign_code')).at(-1)!.fields['sign.code']!, ip, agent)).browser;
    await signPacket(db, token, { name: 'Terry Tenant', consent: true, agree: true, ip, agent, browser, acknowledged: await acksOf(token) });
    expect(await item()).toMatchObject({ done: true });
  });

  it('sends an owner already on the books a listing agreement for their home, with the home\'s county, ZIP and the leasing fee', async () => {
    const w = await workspace();
    await savePropertyFormDetails(db, w.tenantId, staff, w.home.propertyId, { use: 'residential', county: 'Bexar', postalCode: '78201' });
    await expect(savePropertyFormDetails(db, w.tenantId, staff, w.home.propertyId, { use: 'residential', postalCode: '782' })).rejects.toThrow(/ZIP/);
    const subject = { type: 'property' as const, id: w.home.propertyId };
    const { values } = await withTenant(db, w.tenantId, (tx) => formValuesTx(tx, w.tenantId, staff, subject));
    expect(values).toMatchObject({ 'owner.name': 'Olga Owner', 'property.county': 'Bexar', 'property.zip': '78201', 'property.full_address': '12 Elm St, San Antonio, TX 78201',
      'owner.leasing_fee': "50% of one month's rent", 'owner.renewal_fee': '$200.00', 'lease.notice_days': expect.stringMatching(/^\d+$/) });
    const listing = await uploadFormTemplate(db, w.tenantId, staff, { kind: 'owner_agreement', source: 'association', catalogKey: 'txr_1102' }, pdf(await flatForm(1)));
    await saveBoxesNow(w, listing, [box('o', 0, 50, 600, 'owner.name'), box('c', 0, 50, 580, 'property.county'), box('f', 0, 50, 560, 'owner.leasing_fee')]);
    await createPacket(db, w.tenantId, staff, { subjectType: 'property', subjectId: w.home.propertyId, templateIds: [listing] });
    expect(await signNewest(w, await ownerEmail(w), 'Olga Owner')).toEqual({ completed: false });
    expect(await signNewest(w, `${staff.userId}@example.test`, 'Jordan Agent')).toEqual({ completed: true });
    const docs = (await listDocuments(db, w.tenantId, { subjectType: 'property', subjectId: w.home.propertyId })).filter((d) => d.title.endsWith('(signed)'));
    expect(docs.map((d) => [d.title, d.shareOwner])).toEqual([['Residential Listing Agreement, Exclusive Right to Lease (signed)', true]]);
    const text = await pageText((await readFileBytes((await getFile(db, w.tenantId, docs[0]!.fileId))!))!);
    expect(text).toContain('Bexar');
    expect(text).toContain("50% of one month's rent");
  });

  it('asks only for the forms that fit the home: the commercial lease for a commercial property, not for a house', async () => {
    const w = await workspace();
    const house = await uploadFormTemplate(db, w.tenantId, staff, { kind: 'lease', source: 'association', catalogKey: 'txr_2001' }, pdf(await flatForm(1)));
    const shop = await uploadFormTemplate(db, w.tenantId, staff, { kind: 'lease', source: 'association', catalogKey: 'txr_2101' }, pdf(await flatForm(1)));
    for (const id of [house, shop]) await saveBoxesNow(w, id, [box('n', 0, 50, 600, 'tenant.name')]);
    const lease = { type: 'lease' as const, id: w.leaseId };
    expect((await requiredForms(db, w.tenantId, lease)).map((f) => f.name)).toEqual(['Residential Lease']);
    await savePropertyFormDetails(db, w.tenantId, staff, w.home.propertyId, { use: 'commercial' });
    expect((await requiredForms(db, w.tenantId, lease)).map((f) => f.name)).toEqual(['Commercial Lease']);

    // An owner lead says what the property is before it is on the books.
    const l1 = await uploadFormTemplate(db, w.tenantId, staff, { kind: 'owner_agreement', source: 'association', catalogKey: 'txr_1102' }, pdf(await flatForm(1)));
    const l2 = await uploadFormTemplate(db, w.tenantId, staff, { kind: 'owner_agreement', source: 'association', catalogKey: 'txr_1302' }, pdf(await flatForm(1)));
    expect(l1 && l2).toBeTruthy();
    const lead = await createOwnerLead(db, w.tenantId, staff, { name: 'Cora Commercial', email: `cora-${randomUUID().slice(0, 6)}@example.test`, phone: '210-555-0152', propertyAddress: '1 Market St', setup: { name: 'Market', use: 'commercial' } });
    expect((await requiredForms(db, w.tenantId, { type: 'owner_lead', id: lead })).map((f) => f.name)).toContain('Commercial Listing Agreement, Exclusive Right to Lease');
    expect((await requiredForms(db, w.tenantId, { type: 'owner_lead', id: lead })).map((f) => f.name)).not.toContain('Residential Listing Agreement, Exclusive Right to Lease');
  });

  it('asks for the TREC flood notice on residential leases only', async () => {
    const w = await workspace();
    await floodNotice(w);
    const lease = { type: 'lease' as const, id: w.leaseId };
    expect((await requiredForms(db, w.tenantId, lease)).map((f) => f.name)).toContain("Landlord's Floodplain and Flood Notice");
    await savePropertyFormDetails(db, w.tenantId, staff, w.home.propertyId, { use: 'commercial' });
    expect((await requiredForms(db, w.tenantId, lease)).map((f) => f.name)).not.toContain("Landlord's Floodplain and Flood Notice");
  });

  it('sends an owner nothing until the team chose residential or commercial', async () => {
    const w = await workspace();
    const lead = await createOwnerLead(db, w.tenantId, staff, { name: 'Wes Website', email: `wes-${randomUUID().slice(0, 6)}@example.test`, phone: '210-555-0154', propertyAddress: '4 Cedar Rd' });
    const agreement = await checked(w, await uploadFormTemplate(db, w.tenantId, staff, { name: 'Management Agreement', kind: 'owner_agreement', source: 'broker', signerRoles: ['owner'] }, pdf(await makeForm())));
    const why = /4 Cedar Rd is residential or commercial/;
    await expect(createPacket(db, w.tenantId, staff, { subjectType: 'owner_lead', subjectId: lead, templateIds: [agreement], agentSigns: false })).rejects.toThrow(why);
    await expect(sendOwnerAgreement(db, w.tenantId, staff, lead)).rejects.toThrow(why);
    await expect(markOwnerLeadSigned(db, w.tenantId, staff, lead)).rejects.toThrow(why);
    await saveLeadContact(db, w.tenantId, staff, lead, { name: 'Wes Website', email: `wes@example.test`, phone: '210-555-0154', propertyAddress: '4 Cedar Rd', setup: { use: 'commercial' } });
    expect(await createPacket(db, w.tenantId, staff, { subjectType: 'owner_lead', subjectId: lead, templateIds: [agreement], agentSigns: false })).toBeTruthy();
  });
});

/** The page's drawing instructions, as written. */
async function pageRaw(bytes: Buffer, page = 0) {
  const doc = await PDFDocument.load(bytes);
  const contents = doc.getPages()[page]!.node.Contents();
  const streams = contents instanceof PDFArray ? contents.asArray().map((r) => doc.context.lookup(r)) : [contents];
  return streams.map((x) => (x instanceof PDFRawStream ? Buffer.from(decodePDFRawStream(x).decode()).toString('latin1') : '')).join('\n');
}

describe('what the QA review found (Texas REALTORS forms)', () => {
  it('takes a new version\'s source, form and step from the old one, never from the request (QM-TXR-01, 08)', async () => {
    const w = await workspace();
    const id = await uploadFormTemplate(db, w.tenantId, staff, { kind: 'lease', source: 'association', catalogKey: 'txr_2001' }, pdf(await flatForm()));
    await owner.client`update property.association_access set revoked_at = now() where tenant_id = ${w.tenantId}`;
    // Switched off, a request that calls it "our own form" is still the Texas REALTORS form.
    await expect(uploadFormTemplate(db, w.tenantId, staff, { replaces: id, name: 'Mine', kind: 'lease', source: 'broker', catalogKey: null }, pdf(await flatForm()))).rejects.toThrow(/members only/);
    await owner.client`update property.association_access set revoked_at = null where tenant_id = ${w.tenantId}`;
    const next = await uploadFormTemplate(db, w.tenantId, staff, { replaces: id, name: 'Mine', kind: 'other', source: 'broker', catalogKey: null }, pdf(await flatForm()));
    expect(await formTemplate(db, w.tenantId, next)).toMatchObject({ name: 'Residential Lease', source: 'association', catalogKey: 'txr_2001', kind: 'lease', requiredFor: 'lease', signerRoles: ['tenant', 'agent'] });

    // An own form keeps the step and signers it was given when a new version leaves them out.
    const own = await uploadFormTemplate(db, w.tenantId, staff, { name: 'Pool rules', kind: 'addendum', source: 'broker', requiredFor: 'move_in', signerRoles: ['tenant'] }, pdf(await makeForm()));
    const own2 = await uploadFormTemplate(db, w.tenantId, staff, { replaces: own, name: 'Pool rules', kind: 'addendum', source: 'broker' }, pdf(await makeForm()));
    expect(await formTemplate(db, w.tenantId, own2)).toMatchObject({ requiredFor: 'move_in', signerRoles: ['tenant'] });
    // Drawing boxes on a PDF with its own fields does not count as checking those fields.
    await saveBoxesNow(w, own2, [box('b1', 0, 50, 100, 'tenant.name')]);
    expect((await formTemplate(db, w.tenantId, own2)).reviewed).toBe(false);
  });

  it('makes a sample copy with small initials boxes, and keeps it members-only (QM-TXR-02, 06)', async () => {
    const w = await workspace();
    const id = await uploadFormTemplate(db, w.tenantId, staff, { kind: 'lease', source: 'association', catalogKey: 'txr_2001' }, pdf(await flatForm()));
    await saveBoxesNow(w, id, [{ ...box('i1', 0, 380, 40, 'sign.tenant.initials'), w: 18 }, { ...box('a1', 0, 100, 600, 'property.full_address'), w: 30 }]);
    const sample = await previewForm(db, w.tenantId, staff, id, null);
    const text = await pageText(sample.bytes);
    expect(text).toContain('AS');
    expect(text).toContain('\x85'); // "…" in the PDF's own letters
    await owner.client`update property.association_access set revoked_at = now() where tenant_id = ${w.tenantId}`;
    await expect(previewForm(db, w.tenantId, staff, id, null)).rejects.toThrow(/switched off/);
  });

  it('writes upright on a turned page (QM-TXR-07)', async () => {
    const w = await workspace();
    const doc = await PDFDocument.load(await flatForm(1));
    doc.getPages()[0]!.setRotation(degrees(90));
    const id = await uploadFormTemplate(db, w.tenantId, staff, { kind: 'lease', source: 'association', catalogKey: 'txr_2001' }, pdf(Buffer.from(await doc.save())));
    // As shown, the box is 200 wide and 14 high; on the turned page it is 14 by 200.
    await saveBoxesNow(w, id, [{ ...box('t1', 0, 300, 100, 'tenant.name'), w: 14, h: 200 }]);
    const printed = await printForm(db, w.tenantId, staff, id, { type: 'lease', id: w.leaseId });
    expect(await pageText(printed.bytes)).toContain('Terry Tenant');
    // Turned a quarter: the words run up the page, from inside the box's edge.
    expect(await pageRaw(printed.bytes)).toMatch(/ 1 -1 [0-9.]+ 311\.2 101 Tm/);
  });

  it('catches a name too long for its signature line while that signer is signing (QM-TXR-09)', async () => {
    const w = await workspace();
    const id = await uploadFormTemplate(db, w.tenantId, staff, { kind: 'lease', source: 'association', catalogKey: 'txr_2001' }, pdf(await flatForm()));
    await saveBoxesNow(w, id, [box('t1', 0, 100, 600, 'tenant.name'), { ...box('s1', 0, 100, 80, 'sign.tenant.name'), w: 60 }]);
    await saveFormTemplate(db, w.tenantId, staff, id, { name: 'Residential Lease', requiredFor: 'lease', signerRoles: ['tenant'], mapping: {} });
    await createPacket(db, w.tenantId, staff, { subjectType: 'lease', subjectId: w.leaseId, templateIds: [id], agentSigns: false });
    const token = tokenOf((await w.messages('prop_sign_packet')).at(-1)!.fields.sign_link!);
    await sendSigningCode(db, token, ip, agent);
    browser = (await verifySigningCode(db, token, (await w.messages('prop_sign_code')).at(-1)!.fields['sign.code']!, ip, agent)).browser;
    const sign = async (name: string) => signPacket(db, token, { name, consent: true, agree: true, ip, agent, browser, acknowledged: await acksOf(token) });
    await expect(sign('Terry Alexander Montgomery-Wellington Tenant the Third')).rejects.toThrow(/too long for the signature line/);
    expect(await sign('Terry Tenant')).toEqual({ completed: true });
  });
});

describe('what the testers found (Texas REALTORS forms)', () => {
  it('takes a form bigger than one request in parts, joins them, checks them and removes them (AM-02)', async () => {
    const w = await workspace();
    const doc = await PDFDocument.load(await flatForm(2));
    await doc.attach(randomBytes(5 * 1024 * 1024), 'padding.bin', { mimeType: 'application/octet-stream' });
    const big = Buffer.from(await doc.save({ useObjectStreams: false }));
    expect(big.length).toBeGreaterThan(5 * 1024 * 1024);
    const ids: string[] = [];
    for (let at = 0; at < big.length; at += UPLOAD_PART_BYTES) ids.push(await storeUploadPart(db, w.tenantId, staff, big.subarray(at, at + UPLOAD_PART_BYTES)));
    const sha256 = createHash('sha256').update(big).digest('hex');
    // Someone else cannot use these parts, and a wrong fingerprint is refused.
    const other = { type: 'user' as const, userId: `fs-other-${randomUUID().slice(0, 6)}`, role: 'owner' };
    await expect(joinUploadParts(db, w.tenantId, other, { ids, name: 'Listing.pdf', mime: 'application/pdf', size: big.length, sha256 })).rejects.toThrow(/missing/);
    await expect(joinUploadParts(db, w.tenantId, staff, { ids, name: 'Listing.pdf', mime: 'application/pdf', size: big.length, sha256: '0'.repeat(64) })).rejects.toThrow(/whole/);
    const file = await joinUploadParts(db, w.tenantId, staff, { ids, name: 'Listing.pdf', mime: 'application/pdf', size: big.length, sha256 });
    expect(file.bytes.equals(big)).toBe(true);
    expect((await w.q<{ n: number }>(sql`select count(*)::int as n from public.files where purpose = 'upload_part'`))[0]!.n).toBe(0);
    const id = await uploadFormTemplate(db, w.tenantId, staff, { kind: 'owner_agreement', source: 'association', catalogKey: 'txr_1102' }, file);
    expect((await formTemplate(db, w.tenantId, id)).name).toBe('Residential Listing Agreement, Exclusive Right to Lease');
  });

  it('refuses to send when a signer\'s name does not fit the signature box, and tells the office when a signer cannot sign (AM-01)', async () => {
    const w = await workspace();
    const id = await uploadFormTemplate(db, w.tenantId, staff, { kind: 'lease', source: 'association', catalogKey: 'txr_2001' }, pdf(await flatForm()));
    await saveBoxesNow(w, id, [{ ...box('s1', 0, 100, 80, 'sign.tenant.name'), w: 20 }]);
    await saveFormTemplate(db, w.tenantId, staff, id, { name: 'Residential Lease', requiredFor: 'lease', signerRoles: ['tenant'], mapping: {} });
    await expect(createPacket(db, w.tenantId, staff, { subjectType: 'lease', subjectId: w.leaseId, templateIds: [id], agentSigns: false })).rejects.toThrow(/Terry Tenant.*does not fit.*wider/);
    // Wide enough for the name on file; a longer name typed at signing is refused and the office is told.
    const t = await formTemplate(db, w.tenantId, id);
    await saveBoxesNow(w, id, [{ ...box('s1', 0, 100, 80, 'sign.tenant.name'), w: 60 }], boxesVersion(t.fields, t.mapping));
    await createPacket(db, w.tenantId, staff, { subjectType: 'lease', subjectId: w.leaseId, templateIds: [id], agentSigns: false });
    const token = tokenOf((await w.messages('prop_sign_packet')).at(-1)!.fields.sign_link!);
    await sendSigningCode(db, token, ip, agent);
    browser = (await verifySigningCode(db, token, (await w.messages('prop_sign_code')).at(-1)!.fields['sign.code']!, ip, agent)).browser;
    await expect(signPacket(db, token, { name: 'Terry Alexander Montgomery Tenant', consent: true, agree: true, ip, agent, browser, acknowledged: await acksOf(token) })).rejects.toThrow(/office has been told/);
    expect(JSON.stringify(await w.messages('prop_deadline'))).toContain('too long for the signature box');
  });

  it('never drops boxes someone else saved, keeps boxes on the page, and counts only letters as initials (AM-03, 05, 06)', async () => {
    const w = await workspace();
    const id = await uploadFormTemplate(db, w.tenantId, staff, { kind: 'lease', source: 'association', catalogKey: 'txr_2001' }, pdf(await flatForm(1)));
    const t0 = await formTemplate(db, w.tenantId, id);
    const opened = boxesVersion(t0.fields, t0.mapping);
    await saveBoxesNow(w, id, [box('a1', 0, 100, 600, 'tenant.name')], opened);
    await expect(saveBoxesNow(w, id, [box('b1', 0, 100, 500, 'lease.rent')], opened)).rejects.toThrow(/Someone else saved/);
    const t1 = await formTemplate(db, w.tenantId, id);
    await expect(saveBoxesNow(w, id, [box('c1', 0, 500, 600, 'tenant.name')], boxesVersion(t1.fields, t1.mapping))).rejects.toThrow(/runs off the page/);
    expect(initialsOf('Ann Bell & Carl Dee')).toBe('ABCD');
    expect(initialsOf('Zoë  Ötztal-Vance')).toBe('ZÖ');
  });

  it('leaves an owner lead without a residential or commercial choice unchosen (AM-07)', async () => {
    const w = await workspace();
    const lead = await createOwnerLead(db, w.tenantId, staff, { name: 'Wes Website', email: `wes-${randomUUID().slice(0, 6)}@example.test`, propertyAddress: '4 Cedar Rd' });
    expect(await subjectUse(db, w.tenantId, { type: 'owner_lead', id: lead })).toBeNull();
    expect(await subjectUse(db, w.tenantId, { type: 'lease', id: w.leaseId })).toBe('residential');
    // Chosen right from the notice on the lead's forms (QA DR-07).
    await setLeadUse(db, w.tenantId, staff, lead, 'commercial');
    expect(await subjectUse(db, w.tenantId, { type: 'owner_lead', id: lead })).toBe('commercial');
    await expect(setLeadUse(db, w.tenantId, staff, lead, 'garden' as 'commercial')).rejects.toThrow();
  });

  it('offers each place only the forms that belong there (QA DR-11)', () => {
    expect(formFitsSubject({ kind: 'lease', requiredFor: 'lease' }, 'owner_lead')).toBe(false);
    expect(formFitsSubject({ kind: 'owner_agreement', requiredFor: 'owner' }, 'lease')).toBe(false);
    expect(formFitsSubject({ kind: 'other', requiredFor: 'move_in' }, 'owner_lead')).toBe(false);
    expect(formFitsSubject({ kind: 'other', requiredFor: 'move_in' }, 'lease')).toBe(true);
    expect(formFitsSubject({ kind: 'application', requiredFor: null }, 'application')).toBe(true);
    expect(formFitsSubject({ kind: 'notice', requiredFor: null }, 'property')).toBe(true);
  });
});

describe('what the code review found (Texas REALTORS forms)', () => {
  it('keeps where a form is required and who signs it on a new version, whatever the upload says (JG-01)', async () => {
    const w = await workspace();
    const id = await uploadFormTemplate(db, w.tenantId, staff, { kind: 'lease', source: 'association', catalogKey: 'txr_2001' }, pdf(await flatForm()));
    const next = await uploadFormTemplate(db, w.tenantId, staff, { replaces: id, kind: 'lease', source: 'association', catalogKey: 'txr_2001', requiredFor: 'owner', signerRoles: ['owner'] }, pdf(await flatForm()));
    expect(await formTemplate(db, w.tenantId, next)).toMatchObject({ requiredFor: 'lease', signerRoles: ['tenant', 'agent'] });
    const again = await uploadFormTemplate(db, w.tenantId, staff, { replaces: next, kind: 'lease', source: 'association', catalogKey: 'txr_2001', requiredFor: null }, pdf(await flatForm()));
    expect((await formTemplate(db, w.tenantId, again)).requiredFor).toBe('lease');
  });

  it('removes parts never joined after an hour, and caps the parts waiting (JG-02)', async () => {
    const w = await workspace();
    const part = await storeUploadPart(db, w.tenantId, staff, randomBytes(1024));
    expect(await purgeUploadParts(db, w.tenantId)).toBe(0);
    await owner.client`update public.files set created_at = now() - interval '2 hours' where id = ${part}`;
    expect(await purgeUploadParts(db, w.tenantId)).toBe(1);
    for (let i = 0; i < 18; i++) await storeUploadPart(db, w.tenantId, staff, randomBytes(16));
    await expect(storeUploadPart(db, w.tenantId, staff, randomBytes(16))).rejects.toThrow(/Too many files/);
  });

  it('refuses a Texas REALTORS catalog form in the database while switched off, however it is labelled (JG-07)', async () => {
    const w = await workspace();
    await owner.client`update property.association_access set revoked_at = now() where tenant_id = ${w.tenantId}`;
    await expect(w.q(sql`insert into property.form_templates (tenant_id, family_id, name, kind, source, catalog_key, file_id, file_sha256, created_by)
      values (${w.tenantId}, gen_random_uuid(), 'Sneaky', 'lease', 'broker', 'txr_2001', gen_random_uuid(), 'x', 'me')`)).rejects.toThrow();
  });

});

describe('sending by email or WhatsApp, with the details checked first', () => {
  it('reads a phone for WhatsApp the way Texas offices write it', () => {
    expect(whatsappNumber('210-555-0150')).toBe('12105550150');
    expect(whatsappNumber('(210) 555 0150')).toBe('12105550150');
    expect(whatsappNumber('1 210 555 0150')).toBe('12105550150');
    expect(whatsappNumber('+44 20 7946 0958')).toBe('442079460958');
    expect(whatsappNumber('555-0150')).toBeNull();
    expect(whatsappNumber(null)).toBeNull();
    const text = signingWhatsappText({ firstName: 'Terry', business: 'Forms Realty', title: 'Lease forms', link: 'https://x.test/sign/p/abc', codeByEmail: true });
    expect(whatsappLink('210-555-0150', text)).toBe(`https://wa.me/12105550150?text=${encodeURIComponent(text)}`);
    expect(whatsappLink(null, 'hi')).toBe('https://wa.me/?text=hi');
    expect(text).toContain('https://x.test/sign/p/abc');
  });

  it('lets only plain details be typed over: never a signature, a date of signing or a tick', () => {
    expect(cleanFormEdits({ 'lease.rent': ' $1,900.00 ', 'sign.tenant.name': 'Forged', 'flood.in100yr:yes': 'true', 'made.up': 'x', 'tenant.name': 'A\nB' })).toEqual({ 'lease.rent': '$1,900.00', 'tenant.name': 'A B' });
    expect(cleanFormEdits({ 'lease.rent': 'x'.repeat(900) })['lease.rent']).toHaveLength(500);
    const f = new FormData();
    f.append('value:lease.rent', '$2,000.00'); f.append('value:sign.agent.name', 'Nope'); f.append('template', 'x');
    expect(formEditsFrom(f)).toEqual({ 'lease.rent': '$2,000.00' });
  });

  it('sends on WhatsApp: no link email to the tenant, the packet shows the share, and the changed rent is what gets signed', async () => {
    const w = await workspace();
    const leaseForm = await checked(w, await uploadFormTemplate(db, w.tenantId, staff, { name: 'Residential Lease', kind: 'lease', source: 'broker', requiredFor: 'lease', signerRoles: ['tenant', 'agent'] }, pdf(await makeForm({ text: ['Tenant Name', 'Monthly Rent'] }))));
    const before = (await w.messages('prop_sign_packet')).length;
    const id = await createPacket(db, w.tenantId, staff, { subjectType: 'lease', subjectId: w.leaseId, templateIds: [leaseForm], agentSigns: true, channel: 'whatsapp', values: { 'lease.rent': '$1,950.00', 'sign.tenant.name': 'Forged' } });
    expect((await w.messages('prop_sign_packet')).length).toBe(before);
    const [p] = await packetsFor(db, w.tenantId, { type: 'lease', id: w.leaseId });
    expect(p!.id).toBe(id);
    expect(p!.signers.find((s) => s.role === 'tenant')).toMatchObject({ status: 'sent', viaWhatsapp: true });
    expect(p!.signers.find((s) => s.role === 'agent')).toMatchObject({ status: 'waiting', viaWhatsapp: false });
    const [doc] = await w.q<{ filled: Record<string, string> }>(sql`select filled from property.packet_documents where packet_id = ${id}`);
    expect(doc!.filled['lease.rent']).toBe('$1,950.00');
    expect(doc!.filled['tenant.name']).toBe('Terry Tenant');
    expect(Object.keys(doc!.filled).some((k) => k.startsWith('sign.'))).toBe(false);
    const [a] = await w.q<{ detail: { channel: string; changed: string[] } }>(sql`select changes as detail from public.audit_log where action = 'signing.sent' and entity_id = ${w.leaseId} order by at desc limit 1`);
    expect(a!.detail).toMatchObject({ channel: 'whatsapp', changed: ['lease.rent'] });
    // The tenant signs from the shared link; the agent is then emailed as usual.
    const link = await signerLink(db, w.tenantId, staff, p!.signers.find((s) => s.role === 'tenant')!.id);
    const token = tokenOf(link);
    await sendSigningCode(db, token, ip, agent);
    browser = (await verifySigningCode(db, token, (await w.messages('prop_sign_code')).at(-1)!.fields['sign.code']!, ip, agent)).browser;
    await signPacket(db, token, { name: 'Terry Tenant', consent: true, agree: true, ip, agent, browser, acknowledged: await acksOf(token) });
    expect((await w.messages('prop_sign_packet')).length).toBe(before + 1);
  });

  it('prints several forms as one PDF, with the details as changed, and records it', async () => {
    const w = await workspace();
    // Flat forms with a box each, so the filled-in name is on the page itself.
    const a = await uploadFormTemplate(db, w.tenantId, staff, { name: 'Lease A', kind: 'lease', source: 'broker', signerRoles: ['tenant'] }, pdf(await flatForm(1)));
    await saveBoxesNow(w, a, [box('t1', 0, 100, 600, 'tenant.name')]);
    const b = await uploadFormTemplate(db, w.tenantId, staff, { name: 'Addendum B', kind: 'addendum', source: 'broker', signerRoles: ['tenant'] }, pdf(await flatForm(1)));
    await saveBoxesNow(w, b, [box('t1', 0, 100, 600, 'tenant.name')]);
    const out = await printForms(db, w.tenantId, staff, [a, b], { type: 'lease', id: w.leaseId }, { 'tenant.name': 'Terry Q. Tenant' });
    const doc = await PDFDocument.load(out.bytes);
    expect(doc.getPageCount()).toBe(2);
    expect(await pageText(out.bytes, 0)).toContain('Terry Q. Tenant');
    expect(await pageText(out.bytes, 1)).toContain('Terry Q. Tenant');
    expect(out.filename).toMatch(/^2 forms/);
    const printed = await w.q<{ detail: { changed?: string[] } }>(sql`select changes as detail from public.audit_log where action = 'form.printed' and entity_id in (${a}, ${b})`);
    expect(printed).toHaveLength(2);
    expect(printed[0]!.detail.changed).toEqual(['tenant.name']);
    // A preview is not a print: nothing recorded.
    await printForms(db, w.tenantId, staff, [a], { type: 'lease', id: w.leaseId }, {}, { preview: true });
    expect(await w.q(sql`select 1 from public.audit_log where action = 'form.printed' and entity_id = ${a}`)).toHaveLength(1);
  });
});

describe('reading form files inside a transaction (QA JG-R01)', () => {
  it('two sends at once on a pool of two connections both finish', async () => {
    const small = testDb(process.env.DATABASE_URL!, { max: 2 });
    try {
      const ws = [await workspace(), await workspace()];
      const forms: string[] = [];
      for (const w of ws) forms.push(await checked(w, await uploadFormTemplate(db, w.tenantId, staff, { name: 'Pet Addendum', kind: 'addendum', source: 'association', signerRoles: ['tenant'] }, pdf(await makeForm({ text: ['Tenant Name'] })))));
      const sends = Promise.all(ws.map((w, i) => createPacket(small.db, w.tenantId, staff, { subjectType: 'lease', subjectId: w.leaseId, templateIds: [forms[i]!], agentSigns: false })));
      const hung = new Promise((_, reject) => setTimeout(() => reject(new Error('hung: the pool deadlocked')), 10_000));
      expect(await Promise.race([sends, hung])).toHaveLength(2);
    } finally {
      await small.client.end({ timeout: 1 });
    }
  }, 30_000);
});

describe('a damaged PDF (QA JG-R09)', () => {
  it('is refused in plain words', async () => {
    await expect(readPdfFields(Buffer.from('%PDF-1.4\njunk junk junk\n%%EOF'))).rejects.toThrow(/could not be read as a PDF/);
  });
});
