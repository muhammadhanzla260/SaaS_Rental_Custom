import Link from 'next/link';
import { notFound, redirect } from 'next/navigation';
import { bookingInspections, DAMAGE_KINDS, DAMAGE_ZONES, getReservation, PHOTO_ANGLES } from '@rental/cars/server';
import { PageTitle } from '@/components/kit';
import { db } from '@/server/db';
import { pageContext } from '@/server/guards';
import { ReturnForm } from './return-form';

export const metadata = { title: 'Return car' };

/** The car comes back: km, fuel, photos, new damage; the charges are shown before anything is saved. */
export default async function ReturnPage({ params }: { params: Promise<{ tenant: string; id: string }> }) {
  const { tenant: slug, id } = await params;
  const ctx = await pageContext(slug, 'orders.create');
  if (!ctx.tenant.verticals.includes('cars') || !/^[0-9a-f-]{36}$/i.test(id)) notFound();
  const data = await getReservation(db, ctx.tenant.id, id).catch(() => null);
  if (!data) notFound();
  if (data.reservation.status !== 'on_rent') redirect(`/${slug}/reservations/${id}`);
  const out = (await bookingInspections(db, ctx.tenant.id, id)).find((x) => x.kind === 'handover');
  if (!out) redirect(`/${slug}/reservations/${id}`);
  return (
    <main id="main" className="mx-auto flex w-full max-w-[720px] flex-col gap-5 px-[var(--gutter)] py-6">
      <PageTitle
        eyebrow={<Link href={`/${slug}/reservations/${id}`} className="hover:underline">{data.header.number}</Link>}
        title="Return car"
        sub={`${data.className} · due back ${data.reservation.returnAt.toLocaleString(ctx.tenant.locale, { timeZone: ctx.tenant.timezone, weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}`}
      />
      <ReturnForm
        slug={slug}
        reservationId={id}
        kmOut={out.odometerKm}
        fuelOut={out.fuelEighths}
        damageOut={out.damage.map((x) => `${x.zone} ${x.kind}`)}
        angles={[...PHOTO_ANGLES]}
        zones={[...DAMAGE_ZONES]}
        kinds={[...DAMAGE_KINDS]}
        timezone={ctx.tenant.timezone}
        currency={ctx.tenant.currency}
      />
    </main>
  );
}
