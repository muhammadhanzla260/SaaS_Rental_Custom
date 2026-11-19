import Link from 'next/link';
import { notFound, redirect } from 'next/navigation';
import { carsForBooking, DAMAGE_KINDS, DAMAGE_ZONES, getReservation, PHOTO_ANGLES } from '@rental/cars/server';
import { PageTitle } from '@/components/kit';
import { db } from '@/server/db';
import { pageContext } from '@/server/guards';
import { HandoverForm } from './handover-form';

export const metadata = { title: 'Hand over' };

/** At the car: choose it, inspect it with the customer, start the rental. Built for a phone. */
export default async function HandoverPage({ params }: { params: Promise<{ tenant: string; id: string }> }) {
  const { tenant: slug, id } = await params;
  const ctx = await pageContext(slug, 'orders.create');
  if (!ctx.tenant.verticals.includes('cars') || !/^[0-9a-f-]{36}$/i.test(id)) notFound();
  const data = await getReservation(db, ctx.tenant.id, id).catch(() => null);
  if (!data) notFound();
  if (!['confirmed', 'ready'].includes(data.reservation.status)) redirect(`/${slug}/reservations/${id}`);
  const cars = await carsForBooking(db, ctx.tenant.id, id);
  const missing = data.checklist.filter((i) => !i.done && i.key !== 'vehicle').map((i) => i.label);
  return (
    <main id="main" className="mx-auto flex w-full max-w-[720px] flex-col gap-5 px-[var(--gutter)] py-6">
      <PageTitle
        eyebrow={<Link href={`/${slug}/reservations/${id}`} className="hover:underline">{data.header.number}</Link>}
        title="Hand over"
        sub={`${data.className} · ${data.drivers[0]?.fullName ?? ''}`}
      />
      <HandoverForm
        slug={slug}
        reservationId={id}
        cars={cars}
        assigned={data.reservation.vehicleId}
        missing={missing}
        canOverride={ctx.can('approvals.decide') && !ctx.readOnly}
        angles={[...PHOTO_ANGLES]}
        zones={[...DAMAGE_ZONES]}
        kinds={[...DAMAGE_KINDS]}
        signer={data.drivers[0]?.fullName ?? ''}
      />
    </main>
  );
}
