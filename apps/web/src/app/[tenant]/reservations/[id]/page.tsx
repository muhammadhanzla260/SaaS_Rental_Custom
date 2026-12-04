import { testGatewayAllowed } from '@rental/payments';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { label as statusLabel, nextStatuses } from '@rental/cars';
import { bookingInspections, bookingMoney, carsForBooking, getReservation, inputsOf, listClasses, listExtras, listProtection } from '@rental/cars/server';
import { utcToWallTime } from '@rental/core';
import { listLocations } from '@rental/db';
import { format, money } from '@rental/kernel';
import { Card, CardHeader, LinkButton, PageTitle, Pill } from '@/components/kit';
import { db } from '@/server/db';
import { pageContext } from '@/server/guards';
import { BookingMoney, type MoneyView } from './booking-money';
import { ChangeBooking } from './change-booking';
import { DriversKyc, type KycDriver } from './drivers-kyc';
import { AgreementCard } from './agreement-card';
import { InspectionCard, type InspectionView } from './inspection-card';
import { fileUrl } from '@/lib/urls';
import { ReservationActions } from './reservation-actions';

export const metadata = { title: 'Booking' };

const GATE_TITLE = { hold: 'Gate A · Hold', confirm: 'Gate B · Confirm', handover: 'Gate C · Hand-over' } as const;

export default async function ReservationPage({ params }: { params: Promise<{ tenant: string; id: string }> }) {
  const { tenant: slug, id } = await params;
  const ctx = await pageContext(slug, 'orders.view');
  if (!ctx.tenant.verticals.includes('cars') || !/^[0-9a-f-]{36}$/i.test(id)) notFound();
  const data = await getReservation(db, ctx.tenant.id, id).catch(() => null);
  if (!data) notFound();
  const m = await bookingMoney(db, ctx.tenant.id, id);
  // Hand-over and return records, with the car they were for.
  const recorded = await bookingInspections(db, ctx.tenant.id, id);
  const carNames = recorded.length ? new Map((await carsForBooking(db, ctx.tenant.id, id)).map((c) => [c.id, c.label])) : new Map<string, string>();
  const inspectionViews: InspectionView[] = recorded.map((x) => ({
    kind: x.kind, at: x.performedAt.toISOString(), car: carNames.get(x.vehicleId) ?? 'Car', odometerKm: x.odometerKm, fuelEighths: x.fuelEighths, notes: x.notes, overrideReason: x.overrideReason,
    photos: x.photos.map((ph) => ({ angle: ph.angle, url: fileUrl(ctx.tenant.id, ph.fileId) ?? '' })),
    damage: x.damage.map((d) => ({ zone: d.zone, kind: d.kind, note: d.note ?? null, url: d.fileId ? fileUrl(ctx.tenant.id, d.fileId) : null, isNew: !!d.isNew })),
  }));
  // Change booking: what can be picked, and the booking as it is now (in the workspace's time zone).
  const changeable = ['held', 'confirmed', 'ready', 'on_rent'].includes(data.reservation.status) && ctx.can('orders.create') && !ctx.readOnly;
  const change = changeable
    ? await (async () => {
        const [classes, locations, extras, protection] = await Promise.all([listClasses(db, ctx.tenant.id), listLocations(db, ctx.tenant.id), listExtras(db, ctx.tenant.id), listProtection(db, ctx.tenant.id)]);
        const res = data.reservation;
        const p = utcToWallTime(res.pickupAt, ctx.tenant.timezone);
        const rt = utcToWallTime(res.returnAt, ctx.tenant.timezone);
        const inputs = inputsOf(res);
        return {
          classes: classes.filter((c) => c.active || c.id === res.classId).map((c) => ({ id: c.id, label: `${c.name}${c.example ? ` · ${c.example}` : ''}` })),
          locations: locations.filter((l) => l.isActive || l.id === res.pickupLocationId).map((l) => ({ id: l.id, label: l.name })),
          extras: extras.filter((e) => e.active).map((e) => ({ code: e.code, label: e.label })),
          protection: protection.filter((x) => x.active).map((x) => ({ code: x.code, label: x.label })),
          current: {
            pickupDate: p.date, pickupTime: p.time, returnDate: rt.date, returnTime: rt.time, classId: res.classId, pickupLocationId: res.pickupLocationId, returnLocationId: res.returnLocationId,
            extras: Object.fromEntries(inputs.extras.map((x) => [x.code, x.quantity])), protection: inputs.protection ?? '',
          },
        };
      })()
    : null;
  const moneyView: MoneyView = {
    currency: m.currency, total: m.total, credited: m.credited, owed: m.owed, paid: m.paid, balance: m.balance, refunded: m.refunded, deposit: m.deposit, reconciled: m.reconciled,
    // A closed rental still takes payment (return charges); a new deposit only before the car is back.
    open: !['expired', 'declined', 'cancelled', 'no_show'].includes(m.status),
    depositOpen: ['held', 'pending_approval', 'confirmed', 'ready', 'on_rent'].includes(m.status),
    payments: m.payments.map((p) => ({
      id: p.id, purpose: p.purpose, method: p.method, kind: p.kind, status: p.status, amount: p.amount, captured: p.captured, refunded: p.refunded,
      card: p.cardLast4 ? `${p.cardBrand === 'mastercard' ? 'Mastercard' : 'Visa'} •••• ${p.cardLast4}` : null, receiptNumber: p.receiptNumber, failureReason: p.failureReason,
      createdAt: p.createdAt.toISOString(), holdExpiresAt: p.holdExpiresAt?.toISOString() ?? null, releaseAfter: p.releaseAfter ?? null,
    })),
    documents: m.documents.map((d) => ({ id: d.id, kind: d.kind, number: d.number, gross: d.gross, issuedAt: d.issuedAt.toISOString() })),
  };
  const { reservation: r, header, drivers, checklist, approval } = data;
  const when = (d: Date) => d.toLocaleString(ctx.tenant.locale, { timeZone: ctx.tenant.timezone, weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit' });
  const quote = (r.quote ?? null) as null | { lines: { label: string; amount: { amount: number; currency: string } }[]; total: { amount: number; currency: string }; deposit: { amount: number; currency: string } };
  const fm = (m: { amount: number; currency: string }) => format(money(m.amount, m.currency), ctx.tenant.locale);
  const canAct = ctx.can('orders.create') && !ctx.readOnly;
  return (
    <main id="main" className="mx-auto flex w-full max-w-[1000px] flex-col gap-5 px-[var(--gutter)] py-6">
      <PageTitle
        eyebrow={<Link href={`/${slug}/reservations`} className="hover:underline">Bookings</Link>}
        title={<span className="mono">{header.number}</span>}
        sub={`${data.className} · ${when(r.pickupAt)} → ${when(r.returnAt)}`}
        actions={<Pill tone={r.status === 'pending_approval' ? 'warning' : ['confirmed', 'ready'].includes(r.status) ? 'success' : r.status === 'held' ? 'info' : 'neutral'}>{statusLabel(r.status)}</Pill>}
      />
      {canAct && (
        <div className="flex flex-wrap items-start gap-2">
          <ReservationActions slug={slug} id={r.id} canConfirm={r.status === 'held'} canCancel={nextStatuses(r.status).includes('cancelled')} holdExpiresAt={r.holdExpiresAt?.toISOString() ?? null} />
          {change && <ChangeBooking slug={slug} id={r.id} timezone={ctx.tenant.timezone} confirmed={r.status !== 'held'} onRent={r.status === 'on_rent'} {...change} />}
          {['confirmed', 'ready'].includes(r.status) && <LinkButton href={`/${slug}/reservations/${r.id}/handover`}>Hand over</LinkButton>}
          {r.status === 'on_rent' && <LinkButton href={`/${slug}/reservations/${r.id}/return`}>Return car</LinkButton>}
        </div>
      )}
      {data.pendingChange && (
        <Card className="p-4 text-sm" data-testid="pending-change">
          A change is waiting for approval: <strong>{data.pendingChange.title}</strong> ({data.pendingChange.reason}). <Link href={`/${slug}/approvals`} className="font-semibold text-accent-text hover:underline">Open approvals</Link>
        </Card>
      )}
      {approval && (
        <Card className="p-4 text-sm">
          Approval <span className="mono">{approval.number}</span>: <strong>{approval.status}</strong>. <Link href={`/${slug}/approvals${approval.status === 'pending' ? '' : `?show=${approval.status}`}`} className="font-semibold text-accent-text hover:underline">Open approvals</Link>
        </Card>
      )}
      <div className="grid gap-5 lg:grid-cols-2">
        <DriversKyc
          slug={slug}
          reservationId={r.id}
          canView={ctx.can('kyc.view') && !ctx.readOnly}
          canVerify={ctx.can('kyc.verify') && !ctx.readOnly}
          drivers={data.kyc.map((k): KycDriver => {
            const d = drivers.find((x) => x.id === k.driverId)!;
            return {
              driverId: k.driverId, name: k.name, role: k.role, customerId: k.customerId, age: k.age, resident: d.resident, licenceCountry: d.licenceCountry, verified: d.verified,
              requirements: k.requirements.map((q) => ({ key: q.key, label: q.label, state: q.state, docId: q.docId })), warnings: k.warnings,
              documents: k.documents.map((x) => ({ id: x.id, kind: x.kind, label: x.label, last4: x.last4, issuingCountry: x.issuingCountry, expiresOn: x.expiresOn, dateOfBirth: x.dateOfBirth, status: x.status, rejectionReason: x.rejectionReason, hasFront: x.hasFront, hasBack: x.hasBack, source: x.source })),
            };
          })}
        />
        <Card className="flex flex-col gap-2 p-5">
          <CardHeader title="Price" sub={r.snapshotHash ? `Terms locked at confirm · fingerprint ${r.snapshotHash.slice(0, 12)}` : 'Not confirmed yet: the price is re-checked at confirm.'} />
          {quote && (
            <table className="w-full text-sm">
              <tbody>
                {quote.lines.map((l, i) => <tr key={i} className="border-b border-subtle last:border-0"><td className="py-1">{l.label}</td><td className="mono py-1 text-end">{fm(l.amount)}</td></tr>)}
              </tbody>
              <tfoot>
                <tr><td className="pt-2 font-semibold">Total</td><td className="mono pt-2 text-end font-semibold">{fm(quote.total)}</td></tr>
                <tr><td className="text-fg-2">Deposit</td><td className="mono text-end text-fg-2">{fm(quote.deposit)}</td></tr>
              </tfoot>
            </table>
          )}
          {r.riskScore != null && <p className="text-[13px] text-fg-2">Risk check: {r.riskScore} of 100 · {r.riskDecision?.replace('_', ' ')}</p>}
        </Card>
      </div>
      {inspectionViews.map((v) => <InspectionCard key={v.kind} view={v} locale={ctx.tenant.locale} timezone={ctx.tenant.timezone} />)}
      <BookingMoney slug={slug} reservationId={r.id} view={moneyView} locale={ctx.tenant.locale} canTake={ctx.can('payments.record') && !ctx.readOnly} canRefund={ctx.can('payments.refund') && !ctx.readOnly} cardsOn={testGatewayAllowed()} />
      <AgreementCard
        slug={slug}
        reservationId={r.id}
        canAct={ctx.can('orders.create') && !ctx.readOnly}
        locale={ctx.tenant.locale}
        view={{
          signable: data.agreement.signable,
          signed: data.agreement.signed ? { signerName: data.agreement.signed.signerName, signedAt: data.agreement.signed.signedAt.toISOString(), method: data.agreement.signed.method, version: data.agreement.signed.version } : null,
          previous: data.agreement.previous ? { version: data.agreement.previous.version, signedAt: data.agreement.previous.signedAt.toISOString() } : null,
          title: data.agreement.rendered.title, titleAr: data.agreement.rendered.titleAr, hash: data.agreement.rendered.hash, sections: data.agreement.rendered.sections,
          drivers: data.agreement.drivers.map((d) => d.name),
        }}
      />
      <Card className="flex flex-col gap-3 p-5" data-testid="checklist">
        <CardHeader title="Checklist" sub="Customers can finish documents and signing later from a link; only a ready booking can be handed over." />
        {(['hold', 'confirm', 'handover'] as const).map((g) => (
          <div key={g}>
            <p className="mb-1 text-[12px] font-semibold uppercase tracking-wide text-fg-3">{GATE_TITLE[g]}</p>
            <ul className="flex flex-col gap-1">
              {checklist.filter((i) => i.gate === g).map((i) => (
                <li key={i.key} className="flex items-center gap-2 text-sm">
                  <span aria-hidden className={`grid size-5 place-items-center rounded-full text-[11px] font-bold ${i.done ? 'bg-success-bg text-success-fg' : 'bg-sunken text-fg-3'}`}>{i.done ? '✓' : '·'}</span>
                  <span className={i.done ? 'text-fg' : 'text-fg-2'}>{i.label}</span>
                  <span className="sr-only">{i.done ? 'done' : 'to do'}</span>
                </li>
              ))}
            </ul>
          </div>
        ))}
      </Card>
    </main>
  );
}
