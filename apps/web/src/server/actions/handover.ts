'use server';

/** Hand-over at the car (C5): assign a car, record the inspection, start the rental. */
import { revalidatePath } from 'next/cache';
import { z } from 'zod';
import { assignVehicle, handOver, PHOTO_ANGLES, returnCar, settlementText } from '@rental/cars/server';
import { invalid, type ActionResult } from '@rental/kernel';
import { pngFromDataUrl } from '@/lib/png';
import { requirePermission } from '../context';
import { db } from '../db';
import { run } from './run';
import { readUpload } from '@rental/platform';

export async function assignVehicleAction(slug: string, reservationId: string, vehicleId: string): Promise<ActionResult> {
  return run(async () => {
    const ctx = await requirePermission(slug, 'orders.create');
    await assignVehicle(db, ctx.tenant.id, ctx.actor, reservationId, vehicleId);
    revalidatePath(`/${slug}/reservations/${reservationId}`);
    return { ok: true, message: 'Car assigned' };
  });
}

/**
 * FormData: `data` (JSON: reservationId, vehicleId, odometerKm, fuelEighths, damage[], notes, clientRef,
 * override?, signature? as a PNG data URL), `photo_<angle>` files, `damage_<n>` files.
 */
export async function handOverAction(slug: string, fd: FormData): Promise<ActionResult<{ repeated: boolean }>> {
  return run(async (): Promise<ActionResult<{ repeated: boolean }>> => {
    const ctx = await requirePermission(slug, 'orders.create');
    let data: Record<string, unknown>;
    try {
      data = JSON.parse(String(fd.get('data') ?? '{}'));
    } catch {
      return { ok: false, error: 'The form could not be read. Reload and try again.' };
    }
    const override = typeof data.override === 'string' && data.override.trim() ? data.override.trim() : undefined;
    // Letting a car go out before the checklist is complete is a manager's call.
    if (override) await requirePermission(slug, 'approvals.decide');
    const photos = [];
    for (const angle of PHOTO_ANGLES) {
      const f = await readUpload(fd.get(`photo_${angle}`));
      if (f) photos.push({ angle, file: f });
    }
    const damagePhotos = [];
    for (let i = 0; i < 40; i++) {
      const f = await readUpload(fd.get(`damage_${i}`));
      if (!f) break;
      damagePhotos.push(f);
    }
    const sig = typeof data.signature === 'string' && data.signature ? pngFromDataUrl(data.signature) : null;
    try {
      const r = await handOver(db, ctx.tenant.id, ctx.actor, { ...(data as object), override } as never, {
        photos, damagePhotos, signature: sig ? { bytes: sig, mime: 'image/png', filename: 'handover-ack.png' } : null,
      });
      revalidatePath(`/${slug}/reservations`, 'layout');
      return { ok: true, data: { repeated: r.repeated }, message: 'Handed over. The rental is on.' };
    } catch (e) {
      if (e instanceof z.ZodError) return invalid(e);
      throw e;
    }
  });
}

export type ReturnPreview = { lines: { label: string; amount: string }[]; total: string; driven: number; included: number | null; minutesLate: number };

/** What the return will cost, as entered so far (records nothing). */
export async function previewReturnAction(slug: string, raw: Record<string, unknown>): Promise<ActionResult<ReturnPreview>> {
  return run(async (): Promise<ActionResult<ReturnPreview>> => {
    const ctx = await requirePermission(slug, 'orders.create');
    try {
      const r = await returnCar(db, ctx.tenant.id, ctx.actor, { ...(raw as object), dryRun: true } as never);
      const s = r.settlement!;
      const txt = settlementText(s, 'currency' in r && r.currency ? r.currency : ctx.tenant.currency, ctx.tenant.locale);
      return { ok: true, data: { ...txt, driven: s.driven, included: s.included, minutesLate: s.minutesLate } };
    } catch (e) {
      if (e instanceof z.ZodError) return invalid(e);
      throw e;
    }
  });
}

/** FormData: `data` (JSON: reservationId, odometerKm, fuelEighths, returnedAt?, damage[], notes, clientRef), `photo_<angle>`, `damage_<n>`. */
export async function returnCarAction(slug: string, fd: FormData): Promise<ActionResult<{ invoice: string | null }>> {
  return run(async (): Promise<ActionResult<{ invoice: string | null }>> => {
    const ctx = await requirePermission(slug, 'orders.create');
    let data: Record<string, unknown>;
    try {
      data = JSON.parse(String(fd.get('data') ?? '{}'));
    } catch {
      return { ok: false, error: 'The form could not be read. Reload and try again.' };
    }
    const photos = [];
    for (const angle of PHOTO_ANGLES) {
      const f = await readUpload(fd.get(`photo_${angle}`));
      if (f) photos.push({ angle, file: f });
    }
    const damagePhotos = [];
    for (let i = 0; i < 40; i++) {
      const f = await readUpload(fd.get(`damage_${i}`));
      if (!f) break;
      damagePhotos.push(f);
    }
    try {
      const r = await returnCar(db, ctx.tenant.id, ctx.actor, { ...(data as object), dryRun: false } as never, { photos, damagePhotos });
      revalidatePath(`/${slug}/reservations`, 'layout');
      return { ok: true, data: { invoice: r.invoiceNumber ?? null }, message: r.invoiceNumber ? `Returned · return charges on ${r.invoiceNumber}` : 'Returned · no extra charges' };
    } catch (e) {
      if (e instanceof z.ZodError) return invalid(e);
      throw e;
    }
  });
}
