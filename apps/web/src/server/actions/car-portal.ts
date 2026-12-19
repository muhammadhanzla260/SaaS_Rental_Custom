'use server';

/**
 * Agreements and the customer's booking page (C4).
 * Staff: sign at the counter, copy the customer link. Customer (by link token): send document photos, sign.
 */
import { headers } from 'next/headers';
import { revalidatePath } from 'next/cache';
import { bookingLink, orderVertical, signAgreement, signFromPortal, uploadFromPortal, bookingLinkExpired } from '@rental/cars/server';
import { resolveOrderToken } from '@rental/db';
import type { ActionResult } from '@rental/kernel';
import { pngFromDataUrl } from '@/lib/png';
import { requirePermission } from '../context';
import { db } from '../db';
import { run } from './run';
import { readUpload } from '@rental/platform';

async function clientInfo() {
  const h = await headers();
  return { ip: h.get('x-forwarded-for')?.split(',')[0]?.trim() ?? h.get('x-real-ip') ?? null, userAgent: h.get('user-agent') };
}

// --- staff ---------------------------------------------------------------------------------------

export async function signAtCounterAction(slug: string, reservationId: string, raw: { signerName: string; signature: string; shownHash: string; driverId?: string }): Promise<ActionResult> {
  return run(async () => {
    const ctx = await requirePermission(slug, 'orders.create');
    const png = pngFromDataUrl(raw.signature);
    if (!png) return { ok: false, error: 'Draw the signature in the box.' };
    await signAgreement(db, ctx.tenant.id, ctx.actor, {
      reservationId, signerName: raw.signerName, signature: png, shownHash: raw.shownHash, reservationDriverId: raw.driverId ?? null, method: 'counter', ...(await clientInfo()),
    });
    revalidatePath(`/${slug}/reservations/${reservationId}`);
    return { ok: true, message: 'Agreement signed' };
  });
}

export async function customerLinkAction(slug: string, reservationId: string): Promise<ActionResult<{ url: string }>> {
  return run(async () => {
    const ctx = await requirePermission(slug, 'orders.view');
    const l = await bookingLink(db, ctx.tenant.id, reservationId);
    return { ok: true, data: { url: l.url } };
  });
}

// --- customer (link) -------------------------------------------------------------------------------

async function carRef(token: string) {
  const ref = await resolveOrderToken(db, token);
  if (!ref || (await orderVertical(db, ref.tenantId, ref.orderId)) !== 'cars' || (await bookingLinkExpired(db, ref.tenantId, ref.orderId))) return null;
  return ref;
}

export async function portalUploadAction(token: string, fd: FormData): Promise<ActionResult> {
  return run(async (): Promise<ActionResult> => {
    const ref = await carRef(token);
    if (!ref) return { ok: false, error: 'This link is no longer valid. Ask the rental office for a new one.' };
    const str = (k: string) => (typeof fd.get(k) === 'string' ? String(fd.get(k)).trim() : '');
    const front = await readUpload(fd.get('front'));
    if (!front) return { ok: false, error: 'Add a photo of the document.', fieldErrors: { front: 'Add a photo of the document.' } };
    if (!str('number')) return { ok: false, error: 'Enter the document number.', fieldErrors: { number: 'Enter the document number.' } };
    await uploadFromPortal(db, ref.tenantId, ref.orderId, { driverId: str('driverId'), kind: str('kind'), number: str('number'), expiresOn: str('expiresOn'), issuingCountry: str('issuingCountry') }, { front, back: await readUpload(fd.get('back')) });
    revalidatePath(`/q/${token}/booking`);
    return { ok: true, message: 'Sent. The rental office will check it.' };
  });
}

export async function portalSignAction(token: string, raw: { signerName: string; signature: string; shownHash: string }): Promise<ActionResult> {
  return run(async () => {
    const ref = await carRef(token);
    if (!ref) return { ok: false, error: 'This link is no longer valid. Ask the rental office for a new one.' };
    const png = pngFromDataUrl(raw.signature);
    if (!png) return { ok: false, error: 'Draw your signature in the box.' };
    await signFromPortal(db, ref.tenantId, ref.orderId, { signerName: raw.signerName, signature: png, shownHash: raw.shownHash, ...(await clientInfo()) });
    revalidatePath(`/q/${token}/booking`);
    return { ok: true, message: 'Signed. Thank you!' };
  });
}
