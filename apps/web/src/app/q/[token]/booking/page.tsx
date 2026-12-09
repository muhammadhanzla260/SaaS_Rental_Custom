import { notFound } from 'next/navigation';
import { themeCss, type Corners } from '@rental/kernel';
import { bookingLinkExpired, orderVertical, portalView } from '@rental/cars/server';
import { resolveOrderToken } from '@rental/db';
import { fileUrl } from '@/lib/urls';
import { db } from '@/server/db';
import { BookingPortal } from './booking-portal';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'Your car booking', robots: { index: false, follow: false } };

/** The customer's car booking: what is booked, the documents still needed, the agreement to sign. */
export default async function CarBookingPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const ref = await resolveOrderToken(db, token);
  if (!ref || (await orderVertical(db, ref.tenantId, ref.orderId)) !== 'cars' || (await bookingLinkExpired(db, ref.tenantId, ref.orderId))) notFound();
  const v = await portalView(db, ref.tenantId, ref.orderId).catch(() => null);
  if (!v) notFound();
  return (
    <>
      <style dangerouslySetInnerHTML={{ __html: themeCss(v.business.brandColor, 'round' as Corners) }} />
      <BookingPortal
        token={token}
        logo={fileUrl(v.business.tenantId, v.business.logoFileId)}
        view={{ ...v, agreement: { ...v.agreement, signed: v.agreement.signed ? { signerName: v.agreement.signed.signerName, signedAt: v.agreement.signed.signedAt.toISOString() } : null } }}
      />
    </>
  );
}
