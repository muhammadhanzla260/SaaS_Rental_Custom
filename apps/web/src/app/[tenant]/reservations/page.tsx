import Link from 'next/link';
import { notFound } from 'next/navigation';
import { Plus } from 'lucide-react';
import { label as statusLabel, type ReservationStatus } from '@rental/cars';
import { listReservations, searchReservations } from '@rental/cars/server';
import { format, money } from '@rental/kernel';
import { EmptyState, FilterChips, LinkButton, PageTitle, Pill, type Tone } from '@/components/kit';
import { db } from '@/server/db';
import { pageContext } from '@/server/guards';

export const metadata = { title: 'Bookings' };

const TONE: Partial<Record<ReservationStatus, Tone>> = { held: 'info', pending_approval: 'warning', confirmed: 'success', ready: 'success', on_rent: 'violet', closed: 'neutral', cancelled: 'neutral', expired: 'neutral', declined: 'danger', no_show: 'danger' };
const VIEWS: Record<string, ReservationStatus[]> = {
  active: ['held', 'pending_approval', 'confirmed', 'ready', 'on_rent'],
  held: ['held'],
  approval: ['pending_approval'],
  confirmed: ['confirmed', 'ready'],
  ended: ['closed', 'cancelled', 'expired', 'declined', 'no_show'],
};

export default async function ReservationsPage({ params, searchParams }: { params: Promise<{ tenant: string }>; searchParams: Promise<{ show?: string; q?: string }> }) {
  const { tenant: slug } = await params;
  const sp = await searchParams;
  const ctx = await pageContext(slug, 'orders.view');
  if (!ctx.tenant.verticals.includes('cars')) notFound();
  const show = sp.show && VIEWS[sp.show] ? sp.show : 'active';
  const now = Date.now();
  const q = (sp.q ?? '').slice(0, 60);
  const found = q.trim().length >= 2 ? await searchReservations(db, ctx.tenant.id, q) : null;
  const rows = found ? [] : await listReservations(db, ctx.tenant.id, { from: new Date(now - 7 * 86_400_000), to: new Date(now + 60 * 86_400_000), statuses: VIEWS[show] });
  const when = (d: Date) => d.toLocaleString(ctx.tenant.locale, { timeZone: ctx.tenant.timezone, weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
  return (
    <main id="main" className="mx-auto flex w-full max-w-[1100px] flex-col gap-5 px-[var(--gutter)] py-6">
      <PageTitle title="Bookings" sub="Car rentals from a week ago to two months ahead." actions={ctx.can('orders.create') && !ctx.readOnly ? <LinkButton href={`/${slug}/reservations/new`} icon={<Plus className="size-4" />}>New booking</LinkButton> : undefined} />
      <form role="search" action={`/${slug}/reservations`} className="flex gap-2">
        <input name="q" defaultValue={q} type="search" aria-label="Search bookings" placeholder="Booking number, customer name, mobile or email" className="h-10 min-w-0 flex-1 rounded-[var(--radius-control)] border border-control bg-surface px-3 text-sm text-fg" />
        <button type="submit" className="h-10 rounded-[var(--radius-control)] border border-control bg-surface px-4 text-sm font-semibold text-fg hover:bg-sunken">Search</button>
      </form>
      {found ? (
        found.length === 0 ? (
          <EmptyState title={`No booking matches “${q}”`} />
        ) : (
          <ul className="flex flex-col gap-2" data-testid="search-results">
            {found.map((r) => (
              <li key={r.id}>
                <Link href={`/${slug}/reservations/${r.id}`} className="lift flex flex-wrap items-center gap-x-4 gap-y-1 rounded-[var(--radius-card)] border border-subtle bg-surface p-4">
                  <span className="mono w-32 shrink-0 text-sm font-semibold text-fg">{r.number}</span>
                  <span className="min-w-0 flex-1 font-semibold text-fg">{r.customer}</span>
                  <span className="text-[13px] text-fg-2">{when(r.pickupAt)}</span>
                  <Pill tone={TONE[r.status] ?? 'neutral'}>{statusLabel(r.status)}</Pill>
                </Link>
              </li>
            ))}
          </ul>
        )
      ) : null}
      {!found && <FilterChips
        label="Show"
        value={show}
        chips={[
          { value: 'active', label: 'Active', href: `/${slug}/reservations` },
          { value: 'held', label: 'Held', href: `/${slug}/reservations?show=held` },
          { value: 'approval', label: 'Waiting for approval', href: `/${slug}/reservations?show=approval` },
          { value: 'confirmed', label: 'Confirmed', href: `/${slug}/reservations?show=confirmed` },
          { value: 'ended', label: 'Ended', href: `/${slug}/reservations?show=ended` },
        ]}
      />}
      {found ? null : rows.length === 0 ? (
        <EmptyState title="No bookings here" sub="Take a booking at the counter with New booking." />
      ) : (
        <ul className="flex flex-col gap-2">
          {rows.map((r) => (
            <li key={r.id}>
              <Link href={`/${slug}/reservations/${r.id}`} className="lift flex flex-wrap items-center gap-x-4 gap-y-1 rounded-[var(--radius-card)] border border-subtle bg-surface p-4">
                <span className="mono w-32 shrink-0 text-sm font-semibold text-fg">{r.number}</span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate font-semibold text-fg">{r.customerName}</span>
                  <span className="block text-[13px] text-fg-2">{r.className} · {when(r.pickupAt)} → {when(r.returnAt)}</span>
                </span>
                <span className="mono text-sm text-fg">{format(money(r.total, r.currency), ctx.tenant.locale)}</span>
                <Pill tone={TONE[r.status] ?? 'neutral'}>{statusLabel(r.status)}</Pill>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </main>
  );
}
