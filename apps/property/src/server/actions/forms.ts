'use server';

import { revalidatePath } from 'next/cache';
import { z } from 'zod';
import type { ActionResult } from '@rental/kernel';
import { ASSOCIATION_FORMS, FORM_KINDS, formEditsFrom, SEND_CHANNELS, FORM_SOURCES, FORM_STAGES, P, parseBox, REGULATOR_FORMS, SIGNER_ROLES, type PropertyPermission as Permission } from '@rental/property';
import { readUpload } from '@rental/platform';
import {
  createPacket, FORM_SUBJECTS, formTemplate, setLeadUse, joinUploadParts, storeUploadPart, markDocumentAsForm, savePropertyFormDetails, retireFormTemplate, saveFloodAnswers, saveFormBoxes, saveFormTemplate, setPropertySetting, uploadDocument, uploadFormTemplate, voidPacket,
} from '@rental/property/server';
import { ActionError, chosenUse, requirePermission } from '../context';
import { db } from '../db';
import { run } from './run';

type Ctx = Awaited<ReturnType<typeof requirePermission>>;
const text = (f: FormData, k: string) => String(f.get(k) ?? '').trim();
const uuid = (f: FormData, k: string) => z.uuid().parse(text(f, k));
const checked = (f: FormData, k: string) => f.get(k) === 'on';

/** What an action says, and optionally the page to open next. */
type Done = string | { message: string; href: string };
async function act(slug: string, permission: Permission, fn: (ctx: Ctx) => Promise<Done>): Promise<ActionResult<{ href?: string }>> {
  return run(async () => {
    const ctx = await requirePermission(slug, permission);
    if (!ctx.tenant.verticals.includes('property')) throw new ActionError('This workspace does not manage property.');
    try {
      const done = await fn(ctx);
      revalidatePath(`/${slug}`, 'layout');
      return typeof done === 'string' ? { ok: true, message: done } : { ok: true, message: done.message, data: { href: done.href } };
    } catch (e) {
      if (e instanceof z.ZodError) return { ok: false, error: e.issues[0]?.message ?? 'Check the values and try again.' };
      throw e;
    }
  });
}

const roles = (f: FormData) => SIGNER_ROLES.filter((r) => checked(f, `signer_${r}`));
const stage = (f: FormData) => (text(f, 'requiredFor') ? z.enum(FORM_STAGES).parse(text(f, 'requiredFor')) : null);

/** Add a form to the library, or a new version of one. */
export async function uploadFormAction(slug: string, _: unknown, f: FormData) {
  return act(slug, 'settings.manage', async (ctx) => {
    // Where an own form comes from is always chosen, never defaulted (QA AM-R01): association means members-only.
    if (!text(f, 'catalogKey') && !text(f, 'replaces') && !text(f, 'kind')) throw new ActionError('Choose what the form is: a lease, an addendum, a notice and so on.');
    if (!text(f, 'catalogKey') && !text(f, 'replaces') && !text(f, 'source')) throw new ActionError('Choose where the form comes from.');
    // A big PDF came in parts (uploadPartAction); otherwise it is in this request.
    const parts = text(f, 'file__parts');
    const file = parts ? await joinUploadParts(db, ctx.tenant.id, ctx.actor, (() => { try { return JSON.parse(parts); } catch { throw new ActionError('Choose the file again.'); } })()) : await readUpload(f.get('file'));
    if (!file) throw new ActionError('Choose the PDF of the form.');
    // Our own form (not from a catalog card): the brokerage says it may use it, and that is recorded.
    if (!text(f, 'catalogKey') && !text(f, 'replaces') && !checked(f, 'rightsConfirmed')) throw new ActionError('Tick the box to say you may use this form.');
    const catalogKey = text(f, 'catalogKey') ? z.enum([...REGULATOR_FORMS, ...ASSOCIATION_FORMS].map((x) => x.key) as [string, ...string[]]).parse(text(f, 'catalogKey')) : null;
    const id = await uploadFormTemplate(db, ctx.tenant.id, ctx.actor, {
      replaces: text(f, 'replaces') || null, name: text(f, 'name'), catalogKey,
      kind: z.enum(FORM_KINDS).parse(text(f, 'kind') || 'other'), source: z.enum(FORM_SOURCES).parse(text(f, 'source') || (catalogKey ? 'trec' : 'broker')),
      formCode: text(f, 'formCode') || null, effectiveOn: text(f, 'effectiveOn') || null, requiredFor: f.has('requiredFor') ? stage(f) : undefined, signerRoles: roles(f), rightsConfirmed: checked(f, 'rightsConfirmed'),
    }, file);
    // A new version opens itself, so the page shows it and not the old one (QA AM-09).
    if (text(f, 'replaces')) return { message: 'New version added. Check the fields and boxes below.', href: `/${slug}/forms/${id}?edit=1` };
    // A new form opens too, on the next step (QA DR-08): its fields to check, or the boxes to draw on a flat PDF.
    const added = await formTemplate(db, ctx.tenant.id, id);
    const ownFields = added.fields.some((x) => x.type !== 'signature' && !parseBox(x.name));
    return ownFields
      ? { message: 'Form added. Next: check what each field fills with, then open a sample copy.', href: `/${slug}/forms/${id}?edit=1` }
      : { message: 'Form added. Next: draw the boxes where Rent Hatch writes.', href: `/${slug}/forms/${id}?edit=1#boxes` };
  });
}

/** Residential or commercial for an owner lead, from the notice on its forms (QA DR-07). */
export async function leadUseAction(slug: string, _: unknown, f: FormData) {
  return act(slug, 'property.manage', async (ctx) => {
    await setLeadUse(db, ctx.tenant.id, ctx.actor, uuid(f, 'id'), chosenUse(f));
    return 'Saved. The forms for this kind of property are shown now.';
  });
}

/** One part of a big PDF (the host takes 4.5 MB a request). Returns the part's id as the message. */
export async function uploadPartAction(slug: string, _: unknown, f: FormData): Promise<ActionResult> {
  return run(async () => {
    const ctx = await requirePermission(slug, 'settings.manage');
    const part = f.get('part');
    if (!(part instanceof Blob)) throw new ActionError('Choose the file again.');
    return { ok: true, message: await storeUploadPart(db, ctx.tenant.id, ctx.actor, Buffer.from(await part.arrayBuffer())) };
  });
}

/** Save what each field fills with, where the form is required and who signs it. */
export async function saveFormAction(slug: string, _: unknown, f: FormData) {
  return act(slug, 'settings.manage', async (ctx) => {
    const mapping: Record<string, string> = {};
    for (const [k, v] of f.entries()) if (k.startsWith('map:') && typeof v === 'string' && v) mapping[k.slice(4)] = v;
    await saveFormTemplate(db, ctx.tenant.id, ctx.actor, uuid(f, 'id'), { name: text(f, 'name'), requiredFor: stage(f), signerRoles: roles(f), mapping });
    return 'Saved.';
  });
}

/** The boxes drawn on a form, from the form's page (sent as data, not a form post). */
export async function saveFormBoxesAction(slug: string, id: string, boxes: { id: string; page: number; x: number; y: number; w: number; h: number; type: 'text' | 'check'; fills: string }[], version: string): Promise<ActionResult<{ version: string }>> {
  return run(async () => {
    const ctx = await requirePermission(slug, 'settings.manage');
    const next = await saveFormBoxes(db, ctx.tenant.id, ctx.actor, z.uuid().parse(id), boxes, z.string().min(1, 'Reload the page and try again.').max(64).parse(version));
    revalidatePath(`/${slug}/forms/${id}`);
    return { ok: true, message: `Saved ${boxes.length} box${boxes.length === 1 ? '' : 'es'}. Open a sample copy to see them filled.`, data: { version: next } };
  });
}

export async function retireFormAction(slug: string, _: unknown, f: FormData) {
  return act(slug, 'settings.manage', async (ctx) => {
    await retireFormTemplate(db, ctx.tenant.id, ctx.actor, uuid(f, 'id'));
    return 'Retired. Packets that used it keep it.';
  });
}

/** The TREC website notices and the license number, from the forms page. */
export async function brokerNoticesAction(slug: string, _: unknown, f: FormData) {
  return act(slug, 'settings.manage', async (ctx) => {
    await setPropertySetting(db, ctx.tenant.id, ctx.actor, P.trecNotices.key, checked(f, 'trecNotices'));
    await setPropertySetting(db, ctx.tenant.id, ctx.actor, P.brokerLicense.key, text(f, 'license'));
    if (text(f, 'iabsUrl') || f.has('iabsUrl')) await setPropertySetting(db, ctx.tenant.id, ctx.actor, P.iabsUrl.key, text(f, 'iabsUrl'));
    return 'Saved.';
  });
}

/** Residential or commercial, county and ZIP of a home: which forms are offered for it, and what they fill with. */
export async function propertyFormDetailsAction(slug: string, _: unknown, f: FormData) {
  return act(slug, 'property.manage', async (ctx) => {
    await savePropertyFormDetails(db, ctx.tenant.id, ctx.actor, uuid(f, 'propertyId'), {
      use: chosenUse(f), county: text(f, 'county') || null, postalCode: text(f, 'postalCode') || null,
    });
    return 'Saved. The forms offered for this home follow.';
  });
}

export async function floodAnswersAction(slug: string, _: unknown, f: FormData) {
  return act(slug, 'property.manage', async (ctx) => {
    const yn = (k: string) => z.enum(['yes', 'no'], { error: 'Answer each question.' }).parse(text(f, k));
    await saveFloodAnswers(db, ctx.tenant.id, ctx.actor, uuid(f, 'propertyId'), { in100yr: yn('in100yr'), in500yr: yn('in500yr'), flooded5yrs: yn('flooded5yrs'), note: text(f, 'note') || null });
    return 'Flood answers saved. They fill the flood notice on every new lease.';
  });
}

/** Send forms and documents to sign, from a lease or an owner. */
export async function sendPacketAction(slug: string, _: unknown, f: FormData) {
  return act(slug, 'property.manage', async (ctx) => {
    const subjectType = z.enum(FORM_SUBJECTS).parse(text(f, 'subjectType'));
    const templateIds = f.getAll('template').map(String).filter(Boolean);
    const documentIds = f.getAll('document').map(String).filter(Boolean);
    // Email or WhatsApp is chosen each time, never assumed.
    const channel = z.enum(SEND_CHANNELS, { error: 'Choose how to send it: by email or on WhatsApp.' }).parse(text(f, 'channel') || undefined);
    await createPacket(db, ctx.tenant.id, ctx.actor, { subjectType, subjectId: uuid(f, 'subjectId'), templateIds, documentIds, agentSigns: checked(f, 'agentSigns'), title: text(f, 'title') || null, values: formEditsFrom(f), channel });
    const who = subjectType === 'lease' ? 'the tenant' : subjectType === 'application' ? 'the applicant' : 'the owner';
    if (channel === 'whatsapp') return `Ready. Press “Send on WhatsApp” next to ${who} to send their link from your phone${checked(f, 'agentSigns') ? '; you sign after them' : ''}.`;
    return `Sent. ${who[0]!.toUpperCase()}${who.slice(1)} has an email with their signing link${checked(f, 'agentSigns') ? '; you sign after them' : ''}.`;
  });
}

export async function voidPacketAction(slug: string, _: unknown, f: FormData) {
  return act(slug, 'property.manage', async (ctx) => {
    await voidPacket(db, ctx.tenant.id, ctx.actor, uuid(f, 'id'), text(f, 'reason'));
    return 'Cancelled. The signing links no longer work.';
  });
}

/** A form signed outside Rent Hatch (zipForm and Authentisign, paper): upload the signed copy and say which form it is. */
export async function signedElsewhereAction(slug: string, _: unknown, f: FormData) {
  return act(slug, 'property.manage', async (ctx) => {
    const file = await readUpload(f.get('file'));
    if (!file) throw new ActionError('Choose the signed copy.');
    const subjectType = z.enum(FORM_SUBJECTS).parse(text(f, 'subjectType'));
    const subjectId = uuid(f, 'subjectId');
    const familyId = uuid(f, 'family');
    const documentId = await uploadDocument(db, ctx.tenant.id, ctx.actor, {
      subjectType, subjectId, kind: subjectType === 'lease' ? 'lease' : subjectType === 'application' ? 'other' : 'agreement', title: text(f, 'title') || undefined,
      shareTenant: subjectType === 'lease' && checked(f, 'shareTenant'), shareOwner: subjectType === 'property',
    }, file);
    await markDocumentAsForm(db, ctx.tenant.id, ctx.actor, documentId, familyId);
    return 'Uploaded. It counts as signed.';
  });
}
