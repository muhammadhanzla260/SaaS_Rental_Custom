'use server';

/** Server actions for onboarding, inspections, repair service, turnover, leasing deadlines, month reopen and brokerage records. */
import { revalidatePath } from 'next/cache';
import { z } from 'zod';
import type { PropertyPermission as Permission } from '@rental/property';
import { type ActionResult, format, money, parseMajor } from '@rental/kernel';
import {
  addAccommodationRequest, addInspectionPhoto, addOnCallShift, addRentComp, acknowledgeWorkOrder, approveChecklist, listApprovedHome, assignSupervision, assignVendor, closeComplaint, decideAccommodation,
  decideMonthReopen, endSupervision, finalizeInspection, getInspection, issueProposal, logComplaint, logDisposal, markFeeRefunded, openDispute, placeLegalHold, prepareDisposition,
  recordKeysAndPossession, recordLeadIabs, recordNoticeDelivery, recordTenantConfirmation, releaseLegalHold, removeOnCallShift, removeRentComp, requestMonthReopen, resolveDispute,
  respondComplaint, saveInspection, saveLeadContact, saveLeadDetails, saveLicense, saveMoveInDetails, sendOwnerAgreement, setBackupVendor, startInspection, startOwnerOnboarding, tickChecklistItem, uploadDocument,
  getChecklist, repairOps, CONDITIONS, DEDUCTION_CATEGORIES, INSPECTION_KINDS, LICENSE_KINDS, SUPERVISION_ROLES, COMPLAINT_SOURCES, NOTICES, DISPUTE_SUBJECTS,
} from '@rental/property/server';
import { ActionError, requirePermission } from '../context';
import { db } from '../db';
import { run } from './run';
import { readUpload } from '@rental/platform';

type Ctx = Awaited<ReturnType<typeof requirePermission>>;
const text = (f: FormData, k: string) => String(f.get(k) ?? '').trim();
const uuid = (f: FormData, k: string) => z.uuid().parse(text(f, k));
const optUuid = (f: FormData, k: string) => (text(f, k) ? z.uuid().parse(text(f, k)) : null);
const optDate = (f: FormData, k: string) => text(f, k) || null;
const num = (f: FormData, k: string) => (text(f, k) === '' ? null : Number(text(f, k)));
const int = (f: FormData, k: string) => {
  const v = text(f, k);
  if (v === '') return null;
  if (!/^\d{1,6}$/.test(v)) throw new ActionError('Enter a whole number.');
  return Number(v);
};
function cents(f: FormData, k: string, required = true): number | null {
  const v = text(f, k).replaceAll(',', '').replace(/^\$/, '');
  if (!v && !required) return null;
  if (!/^\d{1,9}(\.\d{1,2})?$/.test(v)) throw new ActionError('Enter an amount like 1800 or 1800.50.');
  return parseMajor(v, 'USD').amount;
}

async function act(slug: string, permission: Permission, fn: (ctx: Ctx) => Promise<string>): Promise<ActionResult> {
  return run(async () => {
    const ctx = await requirePermission(slug, permission);
    if (!ctx.tenant.verticals.includes('property')) throw new ActionError('This workspace does not manage property.');
    try {
      const message = await fn(ctx);
      revalidatePath(`/${slug}`, 'layout');
      return { ok: true, message };
    } catch (e) {
      if (e instanceof z.ZodError) return { ok: false, error: e.issues[0]?.message ?? 'Check the values and try again.' };
      throw e;
    }
  });
}

// ---------------------------------------------------------------- owner onboarding

export async function saveLeadDetailsAction(slug: string, _: unknown, f: FormData) {
  return act(slug, 'property.manage', async (ctx) => {
    await saveLeadDetails(db, ctx.tenant.id, ctx.actor, uuid(f, 'id'), {
      beds: num(f, 'beds'), baths: num(f, 'baths'), sqft: int(f, 'sqft'), makeReadyMinor: cents(f, 'makeReady', false), makeReadyDays: int(f, 'makeReadyDays'), makeReadyNote: text(f, 'makeReadyNote'),
    });
    return 'Saved';
  });
}

export async function saveLeadContactAction(slug: string, _: unknown, f: FormData) {
  return act(slug, 'property.manage', async (ctx) => {
    await saveLeadContact(db, ctx.tenant.id, ctx.actor, uuid(f, 'id'), {
      name: text(f, 'name') ?? '', email: text(f, 'email') ?? '', phone: text(f, 'phone') ?? '', propertyAddress: text(f, 'propertyAddress') ?? '',
      setup: { name: text(f, 'propertyName') ?? '', code: text(f, 'code') ?? '', city: text(f, 'city') ?? '', region: text(f, 'region') ?? '', use: text(f, 'use') === 'commercial' ? 'commercial' : 'residential',
        feeBp: f.get('fee') ? Math.round(Number(f.get('fee')) * 100) : null, minimumMinor: cents(f, 'minimum', false), reserveMinor: cents(f, 'reserve', false) },
    });
    return 'Contact details saved';
  });
}

export async function addCompAction(slug: string, _: unknown, f: FormData) {
  return act(slug, 'property.manage', async (ctx) => {
    await addRentComp(db, ctx.tenant.id, ctx.actor, uuid(f, 'id'), {
      address: text(f, 'address'), beds: num(f, 'beds'), baths: num(f, 'baths'), sqft: int(f, 'sqft'), rentMinor: cents(f, 'rent')!,
      status: text(f, 'status') === 'listed' ? 'listed' : 'leased', source: text(f, 'source'), seenOn: optDate(f, 'seenOn') ?? undefined,
    });
    return 'Comparable home added';
  });
}

export async function removeCompAction(slug: string, _: unknown, f: FormData) {
  return act(slug, 'property.manage', async (ctx) => { await removeRentComp(db, ctx.tenant.id, ctx.actor, uuid(f, 'compId')); return 'Removed'; });
}

export async function issueProposalAction(slug: string, _: unknown, f: FormData) {
  return act(slug, 'property.manage', async (ctx) => {
    const via = text(f, 'sentVia');
    await issueProposal(db, ctx.tenant.id, ctx.actor, uuid(f, 'id'), { sentVia: via ? z.enum(['email', 'in_person', 'mail']).parse(via) : null, rentMinor: cents(f, 'rent', false) });
    return via ? 'Proposal made and recorded as sent' : 'Proposal made: download it below';
  });
}

/** Emails the owner their proposal and agreement with a private link; their answer comes back by itself. */
export async function sendAgreementAction(slug: string, _: unknown, f: FormData) {
  return act(slug, 'property.manage', async (ctx) => {
    await sendOwnerAgreement(db, ctx.tenant.id, ctx.actor, uuid(f, 'id'), { rentMinor: cents(f, 'rent', false) });
    return 'Proposal on its way. You will be told when the owner signs or says no.';
  });
}

export async function leadIabsAction(slug: string, _: unknown, f: FormData) {
  return act(slug, 'property.manage', async (ctx) => {
    await recordLeadIabs(db, ctx.tenant.id, ctx.actor, uuid(f, 'id'), z.enum(['email', 'in_person', 'website', 'mail']).parse(text(f, 'method') || 'email'));
    return 'IABS recorded';
  });
}

export async function startOnboardingAction(slug: string, _: unknown, f: FormData) {
  return act(slug, 'property.manage', async (ctx) => { await startOwnerOnboarding(db, ctx.tenant.id, ctx.actor, uuid(f, 'propertyId')); return 'Onboarding started'; });
}

/** Tick a checklist item; a file chosen with it is stored on the property (or the lease) first and linked as the evidence. */
export async function tickChecklistAction(slug: string, _: unknown, f: FormData) {
  return act(slug, 'property.manage', async (ctx) => {
    const id = uuid(f, 'id');
    const mode = text(f, 'mode');
    let documentId = optUuid(f, 'documentId');
    const file = await readUpload(f.get('file'));
    if (file) {
      const c = await getChecklist(db, ctx.tenant.id, id);
      documentId = await uploadDocument(db, ctx.tenant.id, ctx.actor, { subjectType: 'property', subjectId: c.property_id, kind: text(f, 'kind') === 'insurance' ? 'insurance' : 'agreement', title: text(f, 'label').slice(0, 200) || undefined, shareOwner: true }, file);
    }
    await tickChecklistItem(db, ctx.tenant.id, ctx.actor, id, { key: text(f, 'key'), done: mode !== 'undo', na: mode === 'na', note: text(f, 'note') || undefined, documentId });
    return mode === 'undo' ? 'Unticked' : mode === 'na' ? 'Marked not needed' : 'Done';
  });
}

export async function approveChecklistAction(slug: string, _: unknown, f: FormData) {
  return act(slug, 'property.approve', async (ctx) => {
    const listed = await approveChecklist(db, ctx.tenant.id, ctx.actor, uuid(f, 'id'), { useOwnerPhotos: f.get('ownerPhotos') === 'on' });
    return listed ? `Approved. ${listed.text}` : 'Approved';
  });
}

export async function listApprovedHomeAction(slug: string, _: unknown, f: FormData) {
  return act(slug, 'property.manage', async (ctx) => (await listApprovedHome(db, ctx.tenant.id, ctx.actor, uuid(f, 'propertyId'))).text);
}

// ---------------------------------------------------------------- inspections

export async function startInspectionAction(slug: string, _: unknown, f: FormData) {
  return act(slug, 'property.manage', async (ctx) => {
    const kind = z.enum(INSPECTION_KINDS).parse(text(f, 'kind'));
    const [propertyId, unitId] = text(f, 'unit').split(':');
    await startInspection(db, ctx.tenant.id, ctx.actor, { kind, leaseId: optUuid(f, 'leaseId'), propertyId: propertyId ? z.uuid().parse(propertyId) : undefined, unitId: unitId ? z.uuid().parse(unitId) : null, inspectedOn: optDate(f, 'inspectedOn') ?? undefined });
    return 'Inspection started: open it below';
  });
}

export async function saveInspectionAction(slug: string, _: unknown, f: FormData) {
  return act(slug, 'property.manage', async (ctx) => {
    const id = uuid(f, 'id');
    const cur = await getInspection(db, ctx.tenant.id, id);
    if (!cur) throw new ActionError('Inspection not found.');
    const cond = (v: string) => (v ? z.enum(CONDITIONS).parse(v) : null);
    const meters: Record<string, string> = {};
    for (const m of ['electric', 'water', 'gas']) if (text(f, `meter_${m}`)) meters[m] = text(f, `meter_${m}`);
    await saveInspection(db, ctx.tenant.id, ctx.actor, id, {
      inspectedOn: optDate(f, 'inspectedOn') ?? undefined,
      areas: cur.areas.map((a, i) => ({ area: a.area, condition: cond(text(f, `area_${i}`)), note: text(f, `areaNote_${i}`) || null })),
      safety: cur.safety.map((s, i) => ({ item: s.item, ok: text(f, `safety_${i}`) === 'yes' ? true : text(f, `safety_${i}`) === 'no' ? false : null, note: text(f, `safetyNote_${i}`) || null })),
      meters, keys: int(f, 'keys'), notes: text(f, 'notes'), addArea: text(f, 'addArea') || undefined,
    });
    return 'Saved';
  });
}

export async function inspectionPhotoAction(slug: string, _: unknown, f: FormData) {
  return act(slug, 'property.manage', async (ctx) => {
    const file = await readUpload(f.get('file'));
    if (!file) throw new ActionError('Choose a photo.');
    await addInspectionPhoto(db, ctx.tenant.id, ctx.actor, uuid(f, 'id'), text(f, 'area'), file);
    return 'Photo added';
  });
}

export async function finalizeInspectionAction(slug: string, _: unknown, f: FormData) {
  return act(slug, 'property.manage', async (ctx) => { await finalizeInspection(db, ctx.tenant.id, ctx.actor, uuid(f, 'id')); return 'Inspection is final'; });
}

// ---------------------------------------------------------------- repairs

export async function acknowledgeAction(slug: string, _: unknown, f: FormData) {
  return act(slug, 'property.manage', async (ctx) => { await acknowledgeWorkOrder(db, ctx.tenant.id, ctx.actor, uuid(f, 'id')); return 'Acknowledged'; });
}

export async function addOnCallAction(slug: string, _: unknown, f: FormData) {
  return act(slug, 'property.manage', async (ctx) => {
    await addOnCallShift(db, ctx.tenant.id, ctx.actor, { userId: text(f, 'userId'), startsOn: text(f, 'startsOn'), endsOn: text(f, 'endsOn'), phone: text(f, 'phone'), note: text(f, 'note') });
    return 'On-call shift added';
  });
}

export async function removeOnCallAction(slug: string, _: unknown, f: FormData) {
  return act(slug, 'property.manage', async (ctx) => { await removeOnCallShift(db, ctx.tenant.id, ctx.actor, uuid(f, 'id')); return 'Removed'; });
}

export async function backupVendorAction(slug: string, _: unknown, f: FormData) {
  return act(slug, 'property.manage', async (ctx) => { await setBackupVendor(db, ctx.tenant.id, ctx.actor, uuid(f, 'id'), optUuid(f, 'vendorPartyId')); return 'Backup vendor saved'; });
}

export async function sendToBackupAction(slug: string, _: unknown, f: FormData) {
  return act(slug, 'property.manage', async (ctx) => {
    const id = uuid(f, 'id');
    const ops = await repairOps(db, ctx.tenant.id, id);
    if (!ops?.backupVendorPartyId) throw new ActionError('Set a backup vendor first.');
    await assignVendor(db, ctx.tenant.id, ctx.actor, id, { vendorPartyId: ops.backupVendorPartyId });
    await setBackupVendor(db, ctx.tenant.id, ctx.actor, id, null);
    return `Sent to ${ops.backupVendor}`;
  });
}

export async function tenantConfirmationAction(slug: string, _: unknown, f: FormData) {
  return act(slug, 'property.manage', async (ctx) => {
    const fixed = text(f, 'fixed') === 'yes';
    await recordTenantConfirmation(db, ctx.tenant.id, ctx.actor, uuid(f, 'id'), { fixed, feedback: text(f, 'feedback') || undefined });
    return fixed ? 'Recorded: fixed' : 'Recorded: not fixed. The job is open again';
  });
}

// ---------------------------------------------------------------- move-out

export async function keysPossessionAction(slug: string, _: unknown, f: FormData) {
  return act(slug, 'property.manage', async (ctx) => {
    await recordKeysAndPossession(db, ctx.tenant.id, ctx.actor, uuid(f, 'id'), { keys: int(f, 'keys') ?? 0, returnedOn: text(f, 'returnedOn'), note: text(f, 'note') });
    return 'Keys and possession recorded';
  });
}

/** Up to eight deduction rows: description, amount, category, area, beyond-normal-wear, evidence document. */
export async function prepareDeductionsAction(slug: string, _: unknown, f: FormData) {
  return act(slug, 'property.money', async (ctx) => {
    const lines = [];
    for (let i = 0; i < 8; i++) {
      if (!text(f, `desc_${i}`) && !text(f, `amount_${i}`)) continue;
      lines.push({
        description: text(f, `desc_${i}`), amountMinor: cents(f, `amount_${i}`)!, category: z.enum(DEDUCTION_CATEGORIES, 'Pick a category for each deduction.').parse(text(f, `cat_${i}`)),
        area: text(f, `area_${i}`) || null, beyondWear: f.get(`wear_${i}`) === 'on', documentId: optUuid(f, `doc_${i}`),
      });
    }
    const r = await prepareDisposition(db, ctx.tenant.id, ctx.actor, uuid(f, 'id'), lines);
    return `Prepared: refund ${format(money(r.refund, 'USD'), 'en-US')}. A second person approves it.`;
  });
}

// ---------------------------------------------------------------- leasing

export async function feeRefundedAction(slug: string, _: unknown, f: FormData) {
  return act(slug, 'property.money', async (ctx) => { await markFeeRefunded(db, ctx.tenant.id, ctx.actor, uuid(f, 'id'), text(f, 'note')); return 'Refund recorded'; });
}

export async function moveInDetailsAction(slug: string, _: unknown, f: FormData) {
  return act(slug, 'property.manage', async (ctx) => {
    const utilities = [];
    for (let i = 0; i < 5; i++) {
      if (!text(f, `service_${i}`)) continue;
      utilities.push({ service: text(f, `service_${i}`), provider: text(f, `provider_${i}`), inTenantName: f.get(`tenantName_${i}`) === 'on', account: text(f, `account_${i}`) || null });
    }
    await saveMoveInDetails(db, ctx.tenant.id, ctx.actor, uuid(f, 'leaseId'), { keysIssued: int(f, 'keys') ?? 0, accessCodes: text(f, 'codes') || undefined, utilities });
    return 'Saved';
  });
}

// ---------------------------------------------------------------- month reopen

export async function requestReopenAction(slug: string, _: unknown, f: FormData) {
  return act(slug, 'property.money', async (ctx) => { await requestMonthReopen(db, ctx.tenant.id, ctx.actor, uuid(f, 'id'), text(f, 'reason')); return 'Asked: a second person approves the reopening'; });
}

export async function decideReopenAction(slug: string, _: unknown, f: FormData) {
  return act(slug, 'property.approve', async (ctx) => {
    const yes = text(f, 'decision') === 'approve';
    await decideMonthReopen(db, ctx.tenant.id, ctx.actor, uuid(f, 'id'), yes);
    return yes ? 'Month reopened: fix it, then prepare and approve it again' : 'Refused';
  });
}

// ---------------------------------------------------------------- records

export async function addAccommodationAction(slug: string, _: unknown, f: FormData) {
  return act(slug, 'property.approve', async (ctx) => {
    await addAccommodationRequest(db, ctx.tenant.id, ctx.actor, {
      partyId: uuid(f, 'partyId'), kind: text(f, 'kind') === 'modification' ? 'modification' : 'accommodation', request: text(f, 'request'), receivedOn: text(f, 'receivedOn'),
      applicationId: optUuid(f, 'applicationId'), leaseId: optUuid(f, 'leaseId'),
    });
    return 'Request recorded';
  });
}

export async function decideAccommodationAction(slug: string, _: unknown, f: FormData) {
  return act(slug, 'property.approve', async (ctx) => {
    await decideAccommodation(db, ctx.tenant.id, ctx.actor, uuid(f, 'id'), { status: z.enum(['info_requested', 'approved', 'alternative', 'denied', 'withdrawn']).parse(text(f, 'status')), note: text(f, 'note') });
    return 'Saved';
  });
}

export async function openDisputeAction(slug: string, _: unknown, f: FormData) {
  return act(slug, 'property.manage', async (ctx) => {
    await openDispute(db, ctx.tenant.id, ctx.actor, {
      partyId: uuid(f, 'partyId'), subject: z.enum(DISPUTE_SUBJECTS).parse(text(f, 'subject')), propertyId: optUuid(f, 'propertyId'), amountMinor: cents(f, 'amount', false),
      summary: text(f, 'summary'), receivedOn: text(f, 'receivedOn'),
    });
    return 'Dispute recorded';
  });
}

export async function resolveDisputeAction(slug: string, _: unknown, f: FormData) {
  return act(slug, 'property.manage', async (ctx) => {
    await resolveDispute(db, ctx.tenant.id, ctx.actor, uuid(f, 'id'), { status: text(f, 'status') === 'rejected' ? 'rejected' : 'resolved', resolution: text(f, 'resolution') });
    return 'Dispute closed';
  });
}

export async function logComplaintAction(slug: string, _: unknown, f: FormData) {
  return act(slug, 'property.manage', async (ctx) => {
    await logComplaint(db, ctx.tenant.id, ctx.actor, {
      source: z.enum(COMPLAINT_SOURCES).parse(text(f, 'source')), fromName: text(f, 'fromName'), summary: text(f, 'summary'), receivedOn: text(f, 'receivedOn'),
      dueOn: optDate(f, 'dueOn'), assignedTo: text(f, 'assignedTo') || null,
    });
    return 'Complaint logged';
  });
}

export async function respondComplaintAction(slug: string, _: unknown, f: FormData) {
  return act(slug, 'property.manage', async (ctx) => {
    await respondComplaint(db, ctx.tenant.id, ctx.actor, uuid(f, 'id'), { response: text(f, 'response'), respondedOn: text(f, 'respondedOn'), correctiveAction: text(f, 'correctiveAction') });
    return 'Response recorded';
  });
}

export async function closeComplaintAction(slug: string, _: unknown, f: FormData) {
  return act(slug, 'property.approve', async (ctx) => { await closeComplaint(db, ctx.tenant.id, ctx.actor, uuid(f, 'id')); return 'Complaint closed'; });
}

export async function saveLicenseAction(slug: string, _: unknown, f: FormData) {
  return act(slug, 'property.manage', async (ctx) => {
    const documentId = optUuid(f, 'documentId');
    await saveLicense(db, ctx.tenant.id, ctx.actor, {
      id: optUuid(f, 'id'), kind: z.enum(LICENSE_KINDS).parse(text(f, 'kind')), holder: text(f, 'holder'), number: text(f, 'number'),
      issuedOn: optDate(f, 'issuedOn'), expiresOn: optDate(f, 'expiresOn'), documentId, note: text(f, 'note'),
    });
    return 'Saved';
  });
}

export async function assignSupervisionAction(slug: string, _: unknown, f: FormData) {
  return act(slug, 'property.approve', async (ctx) => {
    await assignSupervision(db, ctx.tenant.id, ctx.actor, {
      userId: text(f, 'userId'), role: z.enum(SUPERVISION_ROLES).parse(text(f, 'role')), supervisorUserId: text(f, 'supervisorUserId') || null,
      licenseNumber: text(f, 'licenseNumber'), duties: text(f, 'duties'), startsOn: text(f, 'startsOn'),
    });
    return 'Supervision recorded';
  });
}

export async function endSupervisionAction(slug: string, _: unknown, f: FormData) {
  return act(slug, 'property.approve', async (ctx) => { await endSupervision(db, ctx.tenant.id, ctx.actor, uuid(f, 'id'), text(f, 'endsOn')); return 'Ended'; });
}

export async function recordNoticeAction(slug: string, _: unknown, f: FormData) {
  return act(slug, 'property.manage', async (ctx) => {
    await recordNoticeDelivery(db, ctx.tenant.id, ctx.actor, {
      notice: z.enum(NOTICES).parse(text(f, 'notice')), toName: text(f, 'toName'), method: z.enum(['email', 'in_person', 'website', 'mail', 'portal']).parse(text(f, 'method')),
      givenOn: text(f, 'givenOn'), note: text(f, 'note'), partyId: optUuid(f, 'partyId'), leadId: optUuid(f, 'leadId'),
    });
    return 'Recorded';
  });
}

export async function placeHoldAction(slug: string, _: unknown, f: FormData) {
  return act(slug, 'property.approve', async (ctx) => {
    const [type, id] = text(f, 'subject').split(':');
    await placeLegalHold(db, ctx.tenant.id, ctx.actor, { subjectType: z.enum(['property', 'lease', 'party', 'workspace']).parse(type), subjectId: id ? z.uuid().parse(id) : null, reason: text(f, 'reason') });
    return 'Legal hold placed';
  });
}

export async function releaseHoldAction(slug: string, _: unknown, f: FormData) {
  return act(slug, 'property.approve', async (ctx) => { await releaseLegalHold(db, ctx.tenant.id, ctx.actor, uuid(f, 'id'), text(f, 'note')); return 'Hold released'; });
}

export async function logDisposalAction(slug: string, _: unknown, f: FormData) {
  return act(slug, 'property.approve', async (ctx) => {
    await logDisposal(db, ctx.tenant.id, ctx.actor, {
      what: text(f, 'what'), recordsFrom: optDate(f, 'recordsFrom'), recordsTo: optDate(f, 'recordsTo'), method: z.enum(['shredded', 'deleted', 'returned', 'other']).parse(text(f, 'method')),
      disposedOn: text(f, 'disposedOn'), witness: text(f, 'witness'),
    });
    return 'Disposal logged';
  });
}
