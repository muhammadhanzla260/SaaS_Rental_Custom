'use server';

import { after } from 'next/server';
import { z } from 'zod';
import { can, COACH_PHASE_KEYS, dollarsField, validLatLng } from '@rental/core';
import {
  activeTracking, addCoachPhoto, adminChecklist, closeMaintenanceTicket, coachOrderDetail, createMaintenanceTicket, eventStart, markArrived, recordPayment, removeCoachPhoto,
  reopenCoachPhase, saveCoachPhase, setCoachNotes, setOrderStaff, setTracking, startEnRoute, trackPing, type Fix, type PingResult,
} from '@rental/db';
import { dispatchOrder } from '@rental/messaging';
import type { ActionResult } from '@rental/kernel';
import { ActionError, assertWritable, clientIp, getTenantContext, requirePermission, requireView } from '../context';
import { db } from '../db';
import { drivingEtaMinutes } from '../travel';
import { run } from './run';
import { readUpload } from '@rental/platform';

/** What a support session may not do for a coach: these use the coach's own phone (location) or tell the customer they are coming. */
const SUPPORT_OWN_PHONE = 'Only the coach can do this, from their own phone: it uses their location or texts the customer.';

/**
 * The phone portal: coaches and crew of this workspace. A platform admin's support session works as the coach it
 * picked (view mode is read-only; fix mode can save checklists and photos, logged as platform support for that
 * coach). Suspended workspaces are read-only. ownPhone: steps that only the coach's own phone may take.
 */
async function requireCoach(slug: string, opts: { ownPhone?: boolean } = {}) {
  const ctx = await getTenantContext(slug);
  assertWritable(ctx);
  const ip = await clientIp();
  if (ctx.impersonation) {
    if (!ctx.supportCoach) throw new ActionError('Pick the coach you are helping first.');
    if (opts.ownPhone) throw new ActionError(SUPPORT_OWN_PHONE);
    return { ...ctx, personId: ctx.supportCoach.id, actor: { type: 'platform' as const, userId: ctx.user.id, asUserId: ctx.supportCoach.id, ip } };
  }
  if (!can(ctx.role, 'coach.portal', ctx.membership?.permissions ?? [])) throw new ActionError('The coach portal is for coaches and crew.');
  return { ...ctx, personId: ctx.user.id, actor: { type: 'user' as const, userId: ctx.user.id, ip } };
}

const uuid = z.string().uuid();
const fixSchema = z.object({ lat: z.number(), lng: z.number(), accuracy: z.number().nullish() }).nullish();

function toFix(raw: unknown): Fix | null {
  const p = fixSchema.safeParse(raw);
  if (!p.success || !p.data) return null;
  const at = validLatLng(p.data.lat, p.data.lng);
  return at ? { ...at, accuracyM: p.data.accuracy == null ? null : Math.round(p.data.accuracy) } : null;
}

/** Texts queued by the step go out straight after the response. */
function sendQueued(tenantId: string, orderId: string) {
  after(() => dispatchOrder(db, tenantId, orderId).catch((e) => console.error('[dispatch]', e)));
}

const phaseInput = z.object({
  phase: z.enum(COACH_PHASE_KEYS),
  ticked: z.array(z.string().max(60)).max(20),
  overrideReason: z.string().max(2000).nullish(),
  sopNotes: z.string().max(2000).nullish(),
  damage: z.boolean().optional(),
  damageNotes: z.string().max(2000).nullish(),
});

export async function savePhaseAction(slug: string, orderId: string, raw: unknown): Promise<ActionResult<{ percent: number; locked: boolean; completed: boolean }>> {
  return run(async () => {
    const ctx = await requireCoach(slug);
    const p = phaseInput.safeParse(raw);
    if (!uuid.safeParse(orderId).success || !p.success) return { ok: false, error: 'That save did not look right. Reload and try again.' };
    const r = await saveCoachPhase(db, ctx.tenant.id, ctx.actor, orderId, p.data);
    if (r.damageAlert) sendQueued(ctx.tenant.id, orderId);
    return { ok: true, data: { percent: r.percent, locked: r.locked, completed: r.completed }, message: r.locked ? 'Saved · locked at 100%' : `Saved · ${Math.round(r.percent)}% complete` };
  });
}

const PHOTO_KINDS = ['load', 'setup', 'closeout', 'damage'] as const;

export async function uploadPhotoAction(slug: string, orderId: string, form: FormData): Promise<ActionResult<{ id: string; fileId: string }>> {
  return run(async () => {
    const ctx = await requireCoach(slug);
    const kind = z.enum(PHOTO_KINDS).safeParse(form.get('kind'));
    const file = await readUpload(form.get('file'));
    if (!uuid.safeParse(orderId).success || !kind.success || !file) return { ok: false, error: 'Choose a photo first.' };
    const takenRaw = Number(form.get('takenAt'));
    const photo = await addCoachPhoto(db, ctx.tenant.id, ctx.actor, orderId, kind.data, file, Number.isFinite(takenRaw) && takenRaw > 0 ? new Date(takenRaw) : null);
    return { ok: true, data: { id: photo.id, fileId: photo.fileId } };
  });
}

export async function removePhotoAction(slug: string, orderId: string, photoId: string): Promise<ActionResult> {
  return run(async () => {
    const ctx = await requireCoach(slug);
    if (!uuid.safeParse(orderId).success || !uuid.safeParse(photoId).success) return { ok: false, error: 'Unknown photo.' };
    await removeCoachPhoto(db, ctx.tenant.id, ctx.actor, orderId, photoId);
    return { ok: true };
  });
}

export async function enRouteAction(slug: string, orderId: string, rawFix: unknown): Promise<ActionResult<{ etaMinutes: number | null; text1: boolean; text2: boolean; tracking: boolean }>> {
  return run(async () => {
    const ctx = await requireCoach(slug, { ownPhone: true });
    if (!uuid.safeParse(orderId).success) return { ok: false, error: 'Unknown order.' };
    const r = await startEnRoute(db, ctx.tenant.id, ctx.actor, orderId, toFix(rawFix), drivingEtaMinutes);
    if (r.text1 || r.text2) sendQueued(ctx.tenant.id, orderId);
    return { ok: true, data: r };
  });
}

export async function pingAction(slug: string, orderId: string, rawFix: unknown): Promise<ActionResult<PingResult>> {
  return run(async () => {
    const ctx = await requireCoach(slug, { ownPhone: true });
    const fix = toFix(rawFix);
    if (!uuid.safeParse(orderId).success || !fix) return { ok: false, error: 'No GPS fix.' };
    const r = await trackPing(db, ctx.tenant.id, ctx.actor, orderId, fix, drivingEtaMinutes);
    if (r.text2) sendQueued(ctx.tenant.id, orderId);
    return { ok: true, data: r };
  });
}

export async function trackingAction(slug: string, orderId: string, on: boolean): Promise<ActionResult<{ tracking: boolean }>> {
  return run(async () => {
    const ctx = await requireCoach(slug, { ownPhone: true });
    if (!uuid.safeParse(orderId).success) return { ok: false, error: 'Unknown order.' };
    return { ok: true, data: await setTracking(db, ctx.tenant.id, ctx.actor, orderId, on === true) };
  });
}

export async function arrivedAction(slug: string, orderId: string, rawFix: unknown): Promise<ActionResult<{ distanceM: number | null }>> {
  return run(async () => {
    const ctx = await requireCoach(slug, { ownPhone: true });
    if (!uuid.safeParse(orderId).success) return { ok: false, error: 'Unknown order.' };
    const r = await markArrived(db, ctx.tenant.id, ctx.actor, orderId, toFix(rawFix));
    return { ok: true, data: { distanceM: r.distanceM ?? null } };
  });
}

export async function eventStartAction(slug: string, orderId: string, rawFix: unknown): Promise<ActionResult<{ label: string }>> {
  return run(async () => {
    const ctx = await requireCoach(slug, { ownPhone: true });
    if (!uuid.safeParse(orderId).success) return { ok: false, error: 'Unknown order.' };
    const r = await eventStart(db, ctx.tenant.id, ctx.actor, orderId, toFix(rawFix));
    return { ok: true, data: { label: r.variance.label } };
  });
}

/** After the app reopens: the order still being tracked, so GPS pings resume. */
export async function activeTrackingAction(slug: string): Promise<ActionResult<{ orderId: string; number: string; etaMinutes: number | null } | null>> {
  return run(async () => {
    const ctx = await requireCoach(slug);
    return { ok: true, data: ctx.impersonation ? null : await activeTracking(db, ctx.tenant.id, ctx.personId) };
  });
}

// --- Coaches & crew admin ----------------------------------------------------------------------------------

export type AdminChecklist = Awaited<ReturnType<typeof adminChecklist>>;

export async function adminChecklistAction(slug: string, orderId: string): Promise<ActionResult<AdminChecklist>> {
  return run(async () => {
    const ctx = await requireView(slug, 'coach.manage');
    if (!uuid.safeParse(orderId).success) return { ok: false, error: 'Unknown order.' };
    return { ok: true, data: JSON.parse(JSON.stringify(await adminChecklist(db, ctx.tenant.id, orderId))) };
  });
}

export async function reopenPhaseAction(slug: string, orderId: string, phase: unknown, reason: string): Promise<ActionResult> {
  return run(async () => {
    const ctx = await requirePermission(slug, 'coach.manage');
    const p = z.enum(COACH_PHASE_KEYS).safeParse(phase);
    if (!uuid.safeParse(orderId).success || !p.success) return { ok: false, error: 'Unknown phase.' };
    await reopenCoachPhase(db, ctx.tenant.id, ctx.actor, orderId, p.data, String(reason ?? ''));
    return { ok: true, message: 'Phase reopened. The coach can edit it again.' };
  });
}

const ticketInput = z.object({ orderId: z.string().uuid(), productId: z.string().uuid(), unitId: z.string().uuid().nullish(), notes: z.string().max(2000).nullish() });

export async function createTicketAction(slug: string, raw: unknown): Promise<ActionResult<{ number: string }>> {
  return run(async () => {
    const ctx = await requirePermission(slug, 'coach.manage');
    const p = ticketInput.safeParse(raw);
    if (!p.success) return { ok: false, error: 'Pick the damaged item first.' };
    const t = await createMaintenanceTicket(db, ctx.tenant.id, ctx.actor, p.data);
    return { ok: true, data: { number: t.number }, message: `${t.number} created · the unit is held from bookings` };
  });
}

export async function closeTicketAction(slug: string, ticketId: string): Promise<ActionResult> {
  return run(async () => {
    const ctx = await requirePermission(slug, 'coach.manage');
    if (!uuid.safeParse(ticketId).success) return { ok: false, error: 'Unknown ticket.' };
    const t = await closeMaintenanceTicket(db, ctx.tenant.id, ctx.actor, ticketId);
    return { ok: true, message: `${t.number} closed · the unit is back in service` };
  });
}

// --- staff side: who is on an order -------------------------------------------------------------------

const staffInput = z.object({
  staff: z.array(z.object({ userId: z.string().min(1).max(100), role: z.enum(['coach', 'crew']), isLead: z.boolean().optional() })).max(12),
  coachNotes: z.string().max(4000).nullish(),
});

export async function saveOrderStaffAction(slug: string, orderId: string, raw: unknown): Promise<ActionResult> {
  return run(async () => {
    const ctx = await requirePermission(slug, 'orders.create');
    const p = staffInput.safeParse(raw);
    if (!uuid.safeParse(orderId).success || !p.success) return { ok: false, error: 'That list did not look right. Reload and try again.' };
    await setOrderStaff(db, ctx.tenant.id, ctx.actor, orderId, p.data.staff);
    await setCoachNotes(db, ctx.tenant.id, ctx.actor, orderId, p.data.coachNotes ?? null);
    return { ok: true, message: 'Coaches and crew saved.' };
  });
}

const collectInput = z.object({
  method: z.enum(['cash', 'check'], { error: 'Choose cash or check.' }),
  amount: dollarsField({ required: 'Enter the amount you collected.', max: 1_000_000, maxMessage: 'That amount is too large. Check it.' }),
  reference: z.string().trim().max(80).optional(),
  /** One per Collect form: a retry of the same tap returns the first payment; a new tap records a new one (QA AM-D4). */
  requestKey: z.uuid().optional(),
});

/**
 * Pay the driver: the coach or crew on this order records the cash or check they collected. It is an ordinary
 * payment (receipt, invoices, the customer's promise clears), never more than what is still due.
 */
export async function collectPaymentAction(slug: string, orderId: string, raw: unknown): Promise<ActionResult<{ number: string }>> {
  return run(async () => {
    const ctx = await requireCoach(slug, { ownPhone: true });
    const id = uuid.parse(orderId);
    const p = collectInput.safeParse(raw);
    if (!p.success) return { ok: false, error: p.error.issues[0]?.message ?? 'Check the amount.' };
    // Only staff on this order may collect for it (the same rule as seeing it).
    const detail = await coachOrderDetail(db, ctx.tenant.id, ctx.personId, id);
    const due = detail.order.totals.dueCents;
    if (due <= 0) return { ok: false, error: 'Nothing is due on this order.' };
    if (Math.round(p.data.amount * 100) > due) return { ok: false, error: 'That is more than what is due. Check the amount.' };
    const r = await recordPayment(db, ctx.tenant.id, ctx.actor, id, ctx.prefs, {
      method: p.data.method, amount: p.data.amount, reference: p.data.reference || null, note: 'Collected by crew on site', capToDue: true, requestKey: p.data.requestKey ?? null,
    });
    sendQueued(ctx.tenant.id, id);
    return { ok: true, data: { number: r.payment.number } };
  });
}
