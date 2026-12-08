/**
 * The customer's booking page (C4), reached from the link in their emails: the booking, the documents
 * each driver still needs (upload from the phone; staff verify them), and the agreement to read and sign.
 * Everything here is what the customer may see: no document numbers, no staff notes, no other bookings.
 */
import { eq, sql } from 'drizzle-orm';
import { utcToWallTime } from '@rental/core';
import { ensureOrderToken, quoteUrl, schema, withTenant, type Db, type UploadedFile } from '@rental/db';
import { OrgError, type Actor } from '@rental/platform';
import { format, money } from '@rental/kernel';
import { DOC_LABELS, TWO_SIDED, type DocKind } from '../domain/kyc';
import { agreementInTx, signAgreement } from './agreement';
import { addDriverDocument, kycInTx } from './kyc';
import { reservations, vehicleClasses } from './schema';

const CARS = { verticals: 'cars' as const };
const OPEN = new Set(['held', 'pending_approval', 'confirmed', 'ready']);

/** Which vertical an order belongs to (the shared link resolves before it knows). */
export async function orderVertical(db: Db, tenantId: string, orderId: string): Promise<'events' | 'cars' | null> {
  const rows = await withTenant(db, tenantId, (tx) => tx.execute(sql`select vertical from orders where id = ${orderId}::uuid`), { verticals: 'all' });
  return ((rows as unknown as { vertical: 'events' | 'cars' }[])[0]?.vertical) ?? null;
}

export async function portalView(db: Db, tenantId: string, reservationId: string) {
  return withTenant(db, tenantId, async (tx) => {
    const [r] = await tx.select().from(reservations).where(eq(reservations.id, reservationId)).limit(1);
    if (!r) throw new OrgError('Booking not found.', 'not_found');
    const [h] = await tx.select().from(schema.orders).where(eq(schema.orders.id, reservationId)).limit(1);
    const [t] = await tx.select().from(schema.tenants).where(eq(schema.tenants.id, tenantId)).limit(1);
    const [cls] = await tx.select({ name: vehicleClasses.name, example: vehicleClasses.example }).from(vehicleClasses).where(eq(vehicleClasses.id, r.classId)).limit(1);
    const [loc] = await tx.select({ name: schema.locations.name, tz: schema.locations.timezone, line1: schema.locations.line1, city: schema.locations.city, phone: schema.locations.phone }).from(schema.locations).where(eq(schema.locations.id, r.pickupLocationId)).limit(1);
    const tz = loc?.tz ?? t!.timezone;
    const when = (d: Date) => d.toLocaleString(t!.locale, { timeZone: tz, weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
    const kyc = await kycInTx(tx, reservationId);
    const agreement = await agreementInTx(tx, tenantId, reservationId);
    const cur = h!.currency ?? t!.currency;
    return {
      business: { name: t!.name, phone: loc?.phone ?? t!.phone, email: t!.email, brandColor: t!.brandColor, logoFileId: t!.logoFileId, tenantId },
      booking: {
        number: h!.number, status: r.status, open: OPEN.has(r.status), car: `${cls?.name ?? 'Car'}${cls?.example ? ` · ${cls.example}` : ''}`,
        pickup: when(r.pickupAt), return: when(r.returnAt), branch: loc?.name ?? '', address: [loc?.line1, loc?.city].filter(Boolean).join(', '),
        total: format(money(h!.totalCents, cur), t!.locale), today: utcToWallTime(new Date(), tz).date,
      },
      drivers: kyc.map((d) => ({
        driverId: d.driverId, name: d.name, role: d.role,
        needs: d.requirements.map((q) => {
          const doc = q.docId ? d.documents.find((x) => x.id === q.docId) : null;
          return { key: q.key, label: q.label, state: q.state, twoSided: TWO_SIDED.has(q.key as DocKind), rejectionReason: doc?.status === 'rejected' ? doc.rejectionReason : null };
        }),
      })),
      agreement: {
        signable: agreement.signable, signed: agreement.signed ? { signerName: agreement.signed.signerName, signedAt: agreement.signed.signedAt } : null,
        title: agreement.rendered.title, titleAr: agreement.rendered.titleAr, sections: agreement.rendered.sections, hash: agreement.rendered.hash, signedBefore: !!agreement.previous,
      },
    };
  }, CARS);
}

const CUSTOMER: Actor = { type: 'customer' };

/** The customer sends a document photo for one of their drivers (staff verify it). */
export async function uploadFromPortal(db: Db, tenantId: string, reservationId: string, input: { driverId: string; kind: string; number: string; expiresOn?: string; issuingCountry?: string }, files: { front: UploadedFile | null; back?: UploadedFile | null }) {
  const view = await portalView(db, tenantId, reservationId);
  if (!view.booking.open) throw new OrgError('This booking is closed.', 'invalid');
  const driver = view.drivers.find((d) => d.driverId === input.driverId);
  if (!driver) throw new OrgError('Driver not found on this booking.', 'not_found');
  if (!driver.needs.some((n) => n.key === input.kind)) throw new OrgError(`This booking does not ask for ${DOC_LABELS[input.kind as DocKind] ?? 'that document'}.`, 'invalid');
  return addDriverDocument(db, tenantId, CUSTOMER, {
    reservationDriverId: input.driverId, kind: input.kind as DocKind, number: input.number, expiresOn: input.expiresOn || undefined,
    issuingCountry: input.issuingCountry || undefined, fullName: driver.name, source: 'link', verifiedNow: false,
  }, files);
}

export async function signFromPortal(db: Db, tenantId: string, reservationId: string, s: { signerName: string; signature: Buffer; shownHash: string; ip?: string | null; userAgent?: string | null }) {
  return signAgreement(db, tenantId, CUSTOMER, { reservationId, method: 'link', ...s });
}

/** The customer's link for a booking (created on first use; the same link every time). */
export async function bookingLink(db: Db, tenantId: string, reservationId: string) {
  const token = await withTenant(db, tenantId, (tx) => ensureOrderToken(tx, tenantId, reservationId), CARS);
  return { token, url: `${quoteUrl(token)}/booking` };
}
