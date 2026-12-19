/**
 * Car reservations on the shared order header (C2). Every function runs inside withTenant with the
 * cars vertical in scope, writes the header and the reservation in the same transaction, maps the
 * detailed status to the header stage, and emits its domain event through the outbox.
 */
import { and, asc, desc, eq, gte, inArray, lte, lt, sql } from 'drizzle-orm';
import { toMajorString } from '@rental/kernel';
import { schema, withTenant, type Db, type Tx } from '@rental/db';
import { appendEvent, audit, OrgError, requestApproval, type Actor } from '@rental/platform';
import { holdInput, type HoldInput } from '../contract/inputs';
import { ReservationCancelled, ReservationConfirmed, ReservationHeld, ReservationNeedsApproval } from '../contract/events';
import { assertMove, headerStage, holdsCapacity, type ReservationStatus } from '../domain/reservation';
import { assessRisk } from '../domain/risk';
import { priceInTx, workspaceCars } from './fleet';
import { creditInvoiceTx, issueInvoiceTx } from './billing';
import { inputsOf, storedQuote } from './stored-quote';
import { kycInTx, refreshBookingDrivers } from './kyc';
import { agreementInTx } from './agreement';
export { inputsOf, type StoredInputs, type StoredQuote } from './stored-quote';
import { holds, reservationDrivers, reservations, vehicleClasses } from './schema';

const CARS = { verticals: 'cars' as const };
const pgError = (e: unknown) => (e as { cause?: { code?: string; hint?: string; message?: string } })?.cause ?? (e as { code?: string; hint?: string; message?: string });

export class SoldOutError extends OrgError {
  constructor() {
    super('No car left in this class for these dates.', 'conflict');
  }
}

const actorFor = (a: Actor) => ({ kind: (a.type === 'ai' ? 'agent' : a.type === 'customer' ? 'customer' : a.type === 'user' ? 'user' : 'system') as 'agent' | 'customer' | 'user' | 'system', id: a.userId ?? null });

async function riskFor(tx: Tx, customerId: string, priced: Awaited<ReturnType<typeof priceInTx>>, drivers: { age: number; resident: boolean; licenceCountry: string }[], excludeId?: string) {
  const [c] = await tx.select({ tags: schema.customers.tags }).from(schema.customers).where(eq(schema.customers.id, customerId)).limit(1);
  if (!c) throw new OrgError('Customer not found.', 'not_found');
  const [counts] = (await tx.execute(sql`
    select
      count(*) filter (where o.created_at > now() - interval '24 hours' and o.id is distinct from ${excludeId ?? null}::uuid)::int as recent,
      count(*) filter (where o.status in ('booked','completed'))::int as completed
    from orders o where o.customer_id = ${customerId} and o.vertical = 'cars'`)) as unknown as [{ recent: number; completed: number }];
  const primary = drivers[0]!;
  return assessRisk({
    blacklisted: c.tags.some((t) => t.toLowerCase() === 'blacklist'),
    recentBookings: counts.recent,
    newCustomer: counts.completed === 0,
    licenceCountry: primary.licenceCountry,
    resident: primary.resident,
    youngestDriverAge: Math.min(...drivers.map((d) => d.age)),
    luxury: priced.luxury,
    total: priced.quote.total.amount,
    dailyRate: priced.plan.daily,
  });
}

/**
 * Gate A · Hold: price the booking, check the rules and the risk, write header + reservation + drivers,
 * then take capacity (the database refuses it when the class is sold out). All or nothing.
 */
export async function holdReservation(db: Db, tenantId: string, actor: Actor, raw: HoldInput) {
  const v = holdInput.parse(raw);
  if (v.driverNames.length !== v.drivers.length) throw new OrgError('Give a name for every driver.', 'invalid');
  return withTenant(db, tenantId, async (tx) => {
    const ws = await workspaceCars(tx);
    if (!ws.enabled) throw new OrgError('Car rental is not switched on for this workspace.', 'forbidden');
    const priced = await priceInTx(tx, { ...v, stage: 'search' });
    if (priced.outcome.decision === 'deny') throw new OrgError(priced.outcome.denies.map((d) => d.reason).join('; '), 'invalid');
    const risk = await riskFor(tx, v.customerId, priced, v.drivers);
    if (risk.decision === 'deny') throw new OrgError('This booking cannot be accepted. A manager can review the customer.', 'forbidden');

    const [loc] = await tx.select({ code: schema.locations.code }).from(schema.locations).where(eq(schema.locations.id, v.locationId)).limit(1);
    if (!loc) throw new OrgError('Branch not found.', 'not_found');
    const prefix = `R-${loc.code ?? 'CAR'}-`;
    // Take the class lock (the one cars.place_hold uses; re-entrant in this transaction) BEFORE the booking
    // number: the number's row lock is then held only for the inserts, so bookings in other classes do
    // not queue behind a busy class (QA AC-09).
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${tenantId}::text || ':' || ${v.classId}::text, 0))`);
    const [{ number }] = (await tx.execute(sql`select app_next_number(${`cars_reservation:${prefix}`}, ${prefix}, 5) as number`)) as unknown as [{ number: string }];
    const id = crypto.randomUUID();
    const holdExpiresAt = new Date(Date.now() + v.holdMinutes * 60_000);

    await tx.insert(schema.orders).values({
      tenantId, id, number, vertical: 'cars', status: headerStage('held'), locationId: v.locationId, customerId: v.customerId,
      eventStartsAt: v.pickupAt, eventEndsAt: v.returnAt, totalCents: priced.quote.total.amount, taxCents: priced.quote.tax.amount, currency: priced.currency,
    } as never);
    await tx.insert(reservations).values({
      tenantId, id, status: 'held', classId: v.classId, bookedAs: 'class', pickupLocationId: v.locationId, returnLocationId: v.returnLocationId ?? v.locationId,
      pickupAt: v.pickupAt, returnAt: v.returnAt, pickupKind: v.pickupKind, channel: v.channel, flightNumber: v.flightNumber ?? null, holdExpiresAt,
      quote: storedQuote(priced, { extras: v.extras, protection: v.protection ?? null, discountBp: v.discountBp }) as never,
      riskScore: risk.score, riskDecision: risk.decision, decision: priced.outcome.decision,
    });
    await tx.insert(reservationDrivers).values(
      v.drivers.map((d, i) => ({ tenantId, reservationId: id, customerId: i === 0 ? v.customerId : null, role: (i === 0 ? 'primary' : 'additional') as 'primary' | 'additional', fullName: v.driverNames[i]!, age: d.age, resident: d.resident, licenceCountry: d.licenceCountry, sort: i })),
    );
    const overbook = Number(priced.settings['cars.overbooking_pct'] ?? 0);
    const until = new Date(v.returnAt.getTime() + v.turnaroundMinutes * 60_000);
    try {
      await tx.execute(sql`select cars.place_hold(${id}::uuid, ${v.classId}::uuid, null::uuid, ${v.pickupAt.toISOString()}::timestamptz, ${until.toISOString()}::timestamptz, ${overbook}::int)`);
    } catch (e) {
      if (pgError(e)?.hint === 'sold_out') throw new SoldOutError();
      throw e;
    }
    // Documents the customer already has on file may meet this booking's requirements (cheap check first:
    // most holds are for customers with nothing on file, and the refresh prices the booking again).
    const [onFile] = (await tx.execute(sql`select exists (select 1 from cars.driver_documents where customer_id = ${v.customerId}::uuid and superseded_at is null) as has`)) as unknown as [{ has: boolean }];
    if (onFile?.has) await refreshBookingDrivers(tx, id);
    await appendEvent(tx, tenantId, ReservationHeld, {
      key: `cars.reservation:${id}`, actor: actorFor(actor),
      payload: { reservationId: id, number, classId: v.classId, pickupAt: v.pickupAt.toISOString(), returnAt: v.returnAt.toISOString(), total: priced.quote.total.amount, currency: priced.currency, holdExpiresAt: holdExpiresAt.toISOString() },
    });
    await audit(tx, tenantId, actor, { type: 'cars.reservation', id }, 'cars.reservation_held', { number, total: priced.quote.total.amount, risk: risk.decision });
    return { id, number, total: priced.quote.total, deposit: priced.quote.deposit, risk, decision: priced.outcome.decision, holdExpiresAt };
  }, CARS);
}

async function load(tx: Tx, id: string) {
  const [r] = await tx.select().from(reservations).where(eq(reservations.id, id)).for('update').limit(1);
  if (!r) throw new OrgError('Reservation not found.', 'not_found');
  return r;
}

async function setStatus(tx: Tx, tenantId: string, id: string, from: ReservationStatus, to: ReservationStatus, patch: Partial<typeof reservations.$inferInsert> = {}) {
  assertMove(from, to);
  await tx.update(reservations).set({ ...patch, status: to, updatedAt: new Date(), version: sql`${reservations.version} + 1` as never }).where(and(eq(reservations.id, id), eq(reservations.status, from)));
  await tx.update(schema.orders).set({ status: headerStage(to) } as never).where(eq(schema.orders.id, id));
  if (!holdsCapacity(to)) await tx.update(holds).set({ active: false }).where(and(eq(holds.reservationId, id), eq(holds.active, true)));
  // A closed-off booking keeps no unfinished card attempt waiting for a bank check (QA AM-10).
  if (['cancelled', 'expired', 'declined', 'no_show'].includes(to)) {
    await tx.update(schema.gatewayPayments)
      .set({ status: 'failed', failureReason: `Booking ${to.replace('_', ' ')}: attempt closed`, updatedAt: new Date() })
      .where(and(eq(schema.gatewayPayments.orderId, id), inArray(schema.gatewayPayments.status, ['pending', 'requires_action'])));
  }
  void tenantId;
}

/**
 * Gate B · Confirm: re-check rules (at the Confirm stage) and risk with the stored booking. Anything that
 * needs a person opens an approval and parks the booking in pending_approval. Otherwise the terms are
 * locked (policy snapshot) and the booking is confirmed.
 */
export async function confirmReservation(db: Db, tenantId: string, actor: Actor, id: string, opts: { viaApproval?: boolean } = {}) {
  return withTenant(db, tenantId, async (tx) => {
    const r = await load(tx, id);
    if (r.status !== 'held' && !(opts.viaApproval && r.status === 'pending_approval')) assertMove(r.status, 'confirmed');
    if (r.holdExpiresAt && r.holdExpiresAt <= new Date() && r.status === 'held') throw new OrgError('The hold has expired. Check availability again.', 'conflict');
    const drivers = await tx.select().from(reservationDrivers).where(eq(reservationDrivers.reservationId, id)).orderBy(asc(reservationDrivers.sort));
    const [header] = await tx.select({ number: schema.orders.number, customerId: schema.orders.customerId }).from(schema.orders).where(eq(schema.orders.id, id)).limit(1);
    const priced = await priceInTx(tx, {
      classId: r.classId, locationId: r.pickupLocationId, pickupAt: r.pickupAt, returnAt: r.returnAt, pickupKind: r.pickupKind, channel: r.channel,
      drivers: drivers.map((d) => ({ age: d.age, primary: d.role === 'primary', resident: d.resident, licenceCountry: d.licenceCountry })), ...inputsOf(r), stage: 'confirm',
    });
    if (priced.outcome.decision === 'deny') {
      await setStatus(tx, tenantId, id, r.status, 'declined', { decision: 'deny', cancelReason: priced.outcome.denies.map((d) => d.reason).join('; ') });
      throw new OrgError(`Declined: ${priced.outcome.denies.map((d) => d.reason).join('; ')}`, 'invalid');
    }
    const risk = await riskFor(tx, header!.customerId, priced, drivers, id);
    const reasons = [...priced.outcome.approvals.map((a) => a.reason), ...(risk.decision === 'review' ? risk.reasons.map((x) => x.label) : [])];
    const needsPerson = reasons.length > 0 && !opts.viaApproval;
    // An agent can never confirm a booking that needs review.
    if (needsPerson || (actor.type === 'ai' && risk.decision === 'review')) {
      const { approval } = await requestApproval(tx, tenantId, actor, {
        kind: 'rule',
        subject: { type: 'cars.reservation', id },
        title: `Confirm ${header!.number} · ${priced.className}`,
        reason: reasons.join(' · '),
        locationId: r.pickupLocationId,
        command: { name: 'cars.ConfirmReservation.v1', payload: { reservationId: id } },
        evidence: [
          { label: 'Drivers', value: drivers.map((d) => `${d.fullName} (${d.age}, ${d.resident ? 'resident' : 'visitor'}, ${d.licenceCountry})`).join('; ') },
          { label: 'Risk', value: `${risk.score} of 100 · ${risk.decision}${risk.reasons.length ? ` · ${risk.reasons.map((x) => x.label).join(', ')}` : ''}` },
          { label: 'Total', value: `${priced.quote.total.currency} ${toMajorString(priced.quote.total)}` },
        ],
        requestedBy: { kind: actor.type === 'ai' ? 'agent' : 'user', id: actor.userId ?? null },
        requiredRole: 'manager',
      });
      if (r.status === 'held') await setStatus(tx, tenantId, id, 'held', 'pending_approval', { approvalId: approval.id, riskScore: risk.score, riskDecision: risk.decision, decision: 'approval' });
      await appendEvent(tx, tenantId, ReservationNeedsApproval, { key: `cars.reservation:${id}`, actor: actorFor(actor), payload: { reservationId: id, number: header!.number, classId: r.classId, approvalId: approval.id, reasons } });
      return { status: 'pending_approval' as const, approvalId: approval.id, reasons };
    }
    const now = new Date();
    await setStatus(tx, tenantId, id, r.status, 'confirmed', {
      confirmedAt: now, holdExpiresAt: null, policySnapshot: priced.snapshot as never, snapshotHash: priced.snapshot.hash, riskScore: risk.score, riskDecision: risk.decision, decision: 'allow',
      quote: storedQuote(priced, inputsOf(r)) as never,
    });
    await tx.update(schema.orders).set({ totalCents: priced.quote.total.amount, taxCents: priced.quote.tax.amount } as never).where(eq(schema.orders.id, id));
    // The tax invoice is issued with the confirmation, from the locked quote.
    const invoice = await issueInvoiceTx(tx, tenantId, actor, id);
    await appendEvent(tx, tenantId, ReservationConfirmed, { key: `cars.reservation:${id}`, actor: actorFor(actor), payload: { reservationId: id, number: header!.number, classId: r.classId, total: priced.quote.total.amount, currency: priced.currency, snapshotHash: priced.snapshot.hash } });
    await audit(tx, tenantId, actor, { type: 'cars.reservation', id }, 'cars.reservation_confirmed', { snapshotHash: priced.snapshot.hash, viaApproval: !!opts.viaApproval });
    return { status: 'confirmed' as const, snapshotHash: priced.snapshot.hash, invoiceNumber: invoice.number };
  }, CARS);
}

/** After a manager approves in the inbox: run the confirm the approval was for. */
export async function completeApprovedConfirm(db: Db, tenantId: string, actor: Actor, reservationId: string) {
  return confirmReservation(db, tenantId, actor, reservationId, { viaApproval: true });
}

export async function cancelReservation(db: Db, tenantId: string, actor: Actor, id: string, reason: string, to: 'cancelled' | 'declined' | 'no_show' = 'cancelled') {
  return withTenant(db, tenantId, async (tx) => {
    const r = await load(tx, id);
    await setStatus(tx, tenantId, id, r.status, to, { cancelledAt: new Date(), cancelReason: reason.slice(0, 500) || null });
    // An invoiced booking that is cancelled gets a credit note for what is left on the invoice.
    const credit = await creditInvoiceTx(tx, tenantId, actor, id, reason.trim() || 'Booking cancelled');
    const [h] = await tx.select({ number: schema.orders.number }).from(schema.orders).where(eq(schema.orders.id, id)).limit(1);
    await appendEvent(tx, tenantId, ReservationCancelled, { key: `cars.reservation:${id}`, actor: actorFor(actor), payload: { reservationId: id, number: h!.number, classId: r.classId, from: r.status, reason: reason || null } });
    await audit(tx, tenantId, actor, { type: 'cars.reservation', id }, `cars.reservation_${to}`, { from: r.status, reason });
    return { status: to, creditNote: credit?.number ?? null };
  }, CARS);
}

/** Release holds that were never confirmed (a per-workspace job). */
export async function expireStaleHolds(db: Db, tenantId: string, now = new Date()) {
  return withTenant(db, tenantId, async (tx) => {
    const stale = await tx.select({ id: reservations.id, classId: reservations.classId }).from(reservations).where(and(eq(reservations.status, 'held'), lt(reservations.holdExpiresAt, now))).orderBy(asc(reservations.holdExpiresAt)).limit(50).for('update', { skipLocked: true });
    for (const s of stale) {
      await setStatus(tx, tenantId, s.id, 'held', 'expired', { cancelledAt: now, cancelReason: 'Hold expired' });
      const [h] = await tx.select({ number: schema.orders.number }).from(schema.orders).where(eq(schema.orders.id, s.id)).limit(1);
      await appendEvent(tx, tenantId, ReservationCancelled, { key: `cars.reservation:${s.id}`, actor: { kind: 'system', id: null }, payload: { reservationId: s.id, number: h!.number, classId: s.classId, from: 'held', reason: 'Hold expired' } });
    }
    return stale.length;
  }, CARS);
}

export type ReservationRow = {
  id: string; number: string; status: ReservationStatus; classId: string; className: string; classCode: string; vehicleId: string | null;
  pickupAt: Date; returnAt: Date; pickupLocationId: string; customerName: string; total: number; currency: string; riskDecision: string | null;
};

/** Reservations overlapping a window (fleet calendar, lists). */
export async function listReservations(db: Db, tenantId: string, opts: { from: Date; to: Date; statuses?: ReservationStatus[] }) {
  return withTenant(db, tenantId, async (tx) => {
    const rows = await tx
      .select({
        id: reservations.id, number: schema.orders.number, status: reservations.status, classId: reservations.classId, className: vehicleClasses.name, classCode: vehicleClasses.code,
        vehicleId: reservations.vehicleId, pickupAt: reservations.pickupAt, returnAt: reservations.returnAt, pickupLocationId: reservations.pickupLocationId,
        customerName: sql<string>`coalesce(nullif(trim(coalesce(${schema.customers.firstName}, '') || ' ' || coalesce(${schema.customers.lastName}, '')), ''), ${schema.customers.companyName}, '—')`,
        total: schema.orders.totalCents, currency: schema.orders.currency, riskDecision: reservations.riskDecision,
      })
      .from(reservations)
      .innerJoin(schema.orders, and(eq(schema.orders.tenantId, reservations.tenantId), eq(schema.orders.id, reservations.id)))
      .innerJoin(vehicleClasses, and(eq(vehicleClasses.tenantId, reservations.tenantId), eq(vehicleClasses.id, reservations.classId)))
      .innerJoin(schema.customers, and(eq(schema.customers.tenantId, schema.orders.tenantId), eq(schema.customers.id, schema.orders.customerId)))
      .where(and(lte(reservations.pickupAt, opts.to), gte(reservations.returnAt, opts.from), opts.statuses?.length ? inArray(reservations.status, opts.statuses) : undefined))
      .orderBy(asc(reservations.pickupAt), desc(reservations.createdAt));
    return rows as ReservationRow[];
  }, CARS);
}

/** One reservation with its drivers, approval state and gate checklist (documents arrive in C4, payment in C3). */
/** One reservation with its drivers, checklist, documents and agreement, inside a transaction (hand-over uses it). */
export async function reservationInTx(tx: Tx, tenantId: string, id: string) {
  {
    const [r] = await tx.select().from(reservations).where(eq(reservations.id, id)).limit(1);
    if (!r) throw new OrgError('Reservation not found.', 'not_found');
    const [h] = await tx
      .select({ number: schema.orders.number, customerId: schema.orders.customerId, total: schema.orders.totalCents, currency: schema.orders.currency })
      .from(schema.orders).where(eq(schema.orders.id, id)).limit(1);
    const [cls] = await tx.select({ name: vehicleClasses.name, code: vehicleClasses.code }).from(vehicleClasses).where(eq(vehicleClasses.id, r.classId)).limit(1);
    const drivers = await tx.select().from(reservationDrivers).where(eq(reservationDrivers.reservationId, id)).orderBy(asc(reservationDrivers.sort));
    const approval = r.approvalId ? (await tx.select({ status: schema.approvals.status, number: schema.approvals.number }).from(schema.approvals).where(eq(schema.approvals.id, r.approvalId)).limit(1))[0] ?? null : null;
    // Requirements as of hand-over, from the published rules (nothing is satisfied until documents exist).
    const priced = await priceInTx(tx, {
      classId: r.classId, locationId: r.pickupLocationId, pickupAt: r.pickupAt, returnAt: r.returnAt, pickupKind: r.pickupKind, channel: r.channel,
      drivers: drivers.map((d) => ({ age: d.age, primary: d.role === 'primary', resident: d.resident, licenceCountry: d.licenceCountry })), ...inputsOf(r), stage: 'handover',
    });
    const { gateChecklist } = await import('../domain/reservation');
    const kyc = await kycInTx(tx, id);
    const [pendingChange] = await tx.select({ number: schema.approvals.number, title: schema.approvals.title, reason: schema.approvals.reason }).from(schema.approvals)
      .where(and(eq(schema.approvals.subjectType, 'cars.reservation.change'), eq(schema.approvals.subjectId, id), eq(schema.approvals.status, 'pending'))).limit(1);
    const agreement = await agreementInTx(tx, tenantId, id);
    // Money (C3): paid in full, and the deposit secured by the workspace's deposit method.
    const pays = await tx.select().from(schema.gatewayPayments).where(eq(schema.gatewayPayments.orderId, id));
    const live = (p: (typeof pays)[number]) => p.captured - p.refunded - p.applied;
    const paid = pays.filter((p) => p.purpose !== 'deposit').reduce((s, p) => s + live(p), 0) + pays.reduce((s, p) => s + p.applied, 0);
    const depositHeld = pays.filter((p) => p.purpose === 'deposit').reduce((s, p) => s + (p.status === 'authorized' ? p.amount : live(p)), 0);
    const strategy = String(priced.settings['cars.deposit_strategy'] ?? 'card_hold');
    const depositDue = strategy === 'card_hold' || strategy === 'charge_refund' ? ((r.quote as { deposit?: { amount: number } } | null)?.deposit?.amount ?? 0) : 0;
    const checklist = gateChecklist({
      held: holdsCapacity(r.status),
      approvalNeeded: r.decision === 'approval' || !!r.approvalId,
      approved: approval?.status === 'approved',
      paymentRuleMet: (h?.total ?? 0) > 0 && paid >= (h?.total ?? 0),
      requirements: priced.outcome.requirements.map((q) => ({
        what: q.what, key: q.key, label: `${q.label ?? q.key}${drivers.length > 1 && q.subject.kind === 'driver' ? ` (${drivers[q.subject.index]?.fullName ?? 'driver'})` : ''}`, by: q.by,
        // Documents (C4): met by the driver's verified, still-valid document of that kind.
        satisfied: q.what === 'document' && q.subject.kind === 'driver' ? kyc[q.subject.index]?.requirements.some((x) => x.key === q.key && x.state === 'verified') ?? false : false,
      })),
      driversVerified: kyc.every((d) => d.requirements.every((x) => x.state === 'verified')),
      signed: !!agreement.signed,
      depositSecured: depositHeld >= depositDue,
      vehicleAssigned: !!r.vehicleId,
    });
    const verified = new Map(kyc.map((k) => [k.driverId, k.requirements.every((x) => x.state === 'verified')]));
    return { reservation: r, header: h!, className: cls?.name ?? '', classCode: cls?.code ?? '', drivers: drivers.map((d) => ({ ...d, verified: verified.get(d.id) ?? d.verified })), approval, checklist, kyc, agreement, pendingChange: pendingChange ?? null };
  }
}

export function getReservation(db: Db, tenantId: string, id: string) {
  return withTenant(db, tenantId, (tx) => reservationInTx(tx, tenantId, id), CARS);
}

/** Class × day grid for the fleet calendar: cars available in the class and cars held each day. */
export async function classCalendar(db: Db, tenantId: string, opts: { from: Date; days: number; timezone: string }) {
  const days = Math.min(Math.max(opts.days, 1), 62);
  return withTenant(db, tenantId, async (tx) => {
    const rows = (await tx.execute(sql`
      with d as (
        select generate_series(0, ${days - 1}) as i
      ), day as (
        select i, ((${opts.from.toISOString()}::timestamptz at time zone ${opts.timezone})::date + i) as local_day from d
      ), bounds as (
        select i, local_day,
               (local_day::timestamp at time zone ${opts.timezone}) as starts,
               ((local_day + 1)::timestamp at time zone ${opts.timezone}) as ends
        from day
      )
      select c.id as class_id, b.i,
        (select count(*)::int from cars.vehicles v where v.tenant_id = c.tenant_id and v.class_id = c.id and v.status = 'available') as capacity,
        (select count(*)::int from cars.holds h where h.tenant_id = c.tenant_id and h.class_id = c.id and h.active and h.during && tstzrange(b.starts, b.ends, '[)')) as held
      from cars.vehicle_classes c cross join bounds b
      where c.active
      order by c.sort, c.code, b.i`)) as unknown as { class_id: string; i: number; capacity: number; held: number }[];
    const byClass = new Map<string, { capacity: number; held: number[] }>();
    for (const r of rows) {
      const e = byClass.get(r.class_id) ?? { capacity: r.capacity, held: [] };
      e.held[r.i] = r.held;
      byClass.set(r.class_id, e);
    }
    return byClass;
  }, CARS);
}

/** One search box for bookings: number, customer name, phone or email. */
export async function searchReservations(db: Db, tenantId: string, q: string, limit = 20) {
  const term = q.trim();
  if (term.length < 2) return [];
  const like = `%${term.replace(/[%_\\]/g, (c) => `\\${c}`)}%`;
  return withTenant(db, tenantId, async (tx) => {
    const rows = await tx
      .select({ id: reservations.id, number: schema.orders.number, status: reservations.status, pickupAt: reservations.pickupAt, customer: sql<string>`coalesce(nullif(trim(coalesce(${schema.customers.firstName}, '') || ' ' || coalesce(${schema.customers.lastName}, '')), ''), ${schema.customers.companyName}, '—')` })
      .from(reservations)
      .innerJoin(schema.orders, and(eq(schema.orders.tenantId, reservations.tenantId), eq(schema.orders.id, reservations.id)))
      .innerJoin(schema.customers, and(eq(schema.customers.tenantId, schema.orders.tenantId), eq(schema.customers.id, schema.orders.customerId)))
      .where(sql`(${schema.orders.number} ilike ${like} or ${schema.customers.firstName} ilike ${like} or ${schema.customers.lastName} ilike ${like} or (${schema.customers.firstName} || ' ' || ${schema.customers.lastName}) ilike ${like} or ${schema.customers.phone} ilike ${like} or ${schema.customers.email}::text ilike ${like})`)
      .orderBy(desc(reservations.pickupAt))
      .limit(Math.min(limit, 50));
    return rows;
  }, CARS);
}

/**
 * Impact preview (plan section 7): re-price the last 30 days of bookings with a proposed business-wide
 * value and count those whose total or decision would change. Read-only.
 */
export async function previewSettingImpact(db: Db, tenantId: string, key: string, value: unknown, opts: { days?: number; max?: number } = {}) {
  return withTenant(db, tenantId, async (tx) => {
    const since = new Date(Date.now() - (opts.days ?? 30) * 86_400_000);
    const recent = await tx.select().from(reservations).where(gte(reservations.createdAt, since)).orderBy(desc(reservations.createdAt)).limit(opts.max ?? 300);
    let affected = 0;
    const examples: { id: string; before: number; after: number; beforeDecision: string; afterDecision: string }[] = [];
    for (const r of recent) {
      const drivers = await tx.select().from(reservationDrivers).where(eq(reservationDrivers.reservationId, r.id)).orderBy(asc(reservationDrivers.sort));
      if (!drivers.length) continue;
      const input = {
        classId: r.classId, locationId: r.pickupLocationId, pickupAt: r.pickupAt, returnAt: r.returnAt, pickupKind: r.pickupKind, channel: r.channel,
        drivers: drivers.map((d) => ({ age: d.age, primary: d.role === 'primary', resident: d.resident, licenceCountry: d.licenceCountry })), extras: [], protection: null, discountBp: 0, stage: 'confirm' as const,
      };
      const [now, then] = await Promise.all([priceInTx(tx, input).catch(() => null), priceInTx(tx, input, { [key]: value }).catch(() => null)]);
      if (!now || !then) continue;
      if (now.quote.total.amount !== then.quote.total.amount || now.outcome.decision !== then.outcome.decision || now.quote.deposit.amount !== then.quote.deposit.amount) {
        affected++;
        if (examples.length < 5) examples.push({ id: r.id, before: now.quote.total.amount, after: then.quote.total.amount, beforeDecision: now.outcome.decision, afterDecision: then.outcome.decision });
      }
    }
    return { checked: recent.length, affected, examples };
  }, CARS);
}

/**
 * Cars of a class still free for a period (the same count cars.place_hold uses, read-only), so the
 * counter quote can say "No car left" before Hold car is pressed (QA AM-03). Overbooking is not counted.
 */
export async function classFreeCount(db: Db, tenantId: string, classId: string, from: Date, to: Date, turnaroundMinutes = 60): Promise<number> {
  const until = new Date(to.getTime() + turnaroundMinutes * 60_000);
  return withTenant(db, tenantId, async (tx) => {
    const [r] = (await tx.execute(sql`
      select
        (select count(*)::int from cars.vehicles v where v.class_id = ${classId}::uuid and v.status = 'available'
           and (v.in_fleet_from is null or v.in_fleet_from <= ${from.toISOString()}::date)
           and (v.in_fleet_to is null or v.in_fleet_to >= ${until.toISOString()}::date)) as capacity,
        (select count(*)::int from cars.holds h where h.class_id = ${classId}::uuid and h.active
           and h.during && tstzrange(${from.toISOString()}::timestamptz, ${until.toISOString()}::timestamptz, '[)')) as taken`)) as unknown as [{ capacity: number; taken: number }];
    return Math.max(0, r.capacity - r.taken);
  }, { verticals: 'cars' });
}
