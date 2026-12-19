/**
 * Change a booking (dates, car class, branches, extras, protection, discount). All in one transaction:
 * re-price under the current rules, give back the car and take it again for the new times (a sold-out
 * class refuses the change and the booking stays as it was), re-lock the terms of a confirmed booking,
 * and, when an invoiced price changed, credit the old invoice and issue a new one. A change that a rule
 * says needs a manager goes to the approvals inbox; once approved it is applied (and re-checked) then.
 */
import { periodProblem } from '../domain/period';
import { and, asc, eq, sql } from 'drizzle-orm';
import { toMajorString } from '@rental/kernel';
import { schema, withTenant, type Db, type Tx } from '@rental/db';
import { appendEvent, audit, OrgError, requestApproval, type Actor } from '@rental/platform';
import { ReservationModified } from '../contract/events';
import { z } from 'zod';
import { creditInvoiceTx, issueInvoiceTx, openInvoice } from './billing';
import { priceInTx } from './fleet';
import { SoldOutError } from './reservations';
import { refreshBookingDrivers } from './kyc';
import { inputsOf, storedQuote, type StoredInputs } from './stored-quote';
import { holds, reservationDrivers, reservations, vehicleClasses } from './schema';

const CARS = { verticals: 'cars' as const };
const CHANGEABLE = new Set(['held', 'confirmed', 'ready', 'on_rent']);
/** While the car is out, only the return can move (an extension or an early return). */
const ON_RENT_CHANGES = new Set(['return time', 'return branch']);
const pgError = (e: unknown) => (e as { cause?: { hint?: string } })?.cause ?? (e as { hint?: string });

export const modifyInput = z.object({
  pickupAt: z.coerce.date().optional(),
  returnAt: z.coerce.date().optional(),
  classId: z.string().uuid().optional(),
  pickupLocationId: z.string().uuid().optional(),
  returnLocationId: z.string().uuid().optional(),
  extras: z.array(z.object({ code: z.string(), quantity: z.number().int().min(1).max(10) })).max(20).optional(),
  protection: z.string().nullable().optional(),
  discountBp: z.number().int().min(0).max(10_000).optional(),
  turnaroundMinutes: z.number().int().min(0).max(24 * 60).default(60),
  /** Preview only: price the change without saving it. */
  dryRun: z.boolean().default(false),
  /** Set only when a manager approved this change in the inbox (never from a form). */
  viaApproval: z.boolean().default(false),
});
export type ModifyInput = z.input<typeof modifyInput>;

type Row = typeof reservations.$inferSelect;

function describe(r: Row, next: { pickupAt: Date; returnAt: Date; classId: string; pickupLocationId: string; returnLocationId: string }, before: StoredInputs, after: StoredInputs) {
  const out: string[] = [];
  if (+r.pickupAt !== +next.pickupAt) out.push('pick-up time');
  if (+r.returnAt !== +next.returnAt) out.push('return time');
  if (r.classId !== next.classId) out.push('car class');
  if (r.pickupLocationId !== next.pickupLocationId) out.push('pick-up branch');
  if (r.returnLocationId !== next.returnLocationId) out.push('return branch');
  const ex = (i: StoredInputs) => JSON.stringify([...i.extras].sort((a, b) => a.code.localeCompare(b.code)));
  if (ex(before) !== ex(after)) out.push('extras');
  if ((before.protection ?? null) !== (after.protection ?? null)) out.push('protection');
  if (before.discountBp !== after.discountBp) out.push('discount');
  return out;
}

async function modifyTx(tx: Tx, tenantId: string, actor: Actor, id: string, v: z.output<typeof modifyInput>) {
  const [r] = await tx.select().from(reservations).where(eq(reservations.id, id)).for('update').limit(1);
  if (!r) throw new OrgError('Booking not found.', 'not_found');
  if (!CHANGEABLE.has(r.status)) throw new OrgError(`A ${r.status.replace('_', ' ')} booking cannot be changed.`, 'invalid');
  const before = inputsOf(r);
  const after: StoredInputs = { extras: v.extras ?? before.extras, protection: v.protection === undefined ? before.protection : v.protection, discountBp: v.discountBp ?? before.discountBp };
  const next = {
    pickupAt: v.pickupAt ?? r.pickupAt, returnAt: v.returnAt ?? r.returnAt, classId: v.classId ?? r.classId,
    pickupLocationId: v.pickupLocationId ?? r.pickupLocationId, returnLocationId: v.returnLocationId ?? v.pickupLocationId ?? r.returnLocationId,
  };
  // Same date rules as a new booking; a pick-up that is not moved may already be in the past (on rent).
  const moved = next.pickupAt.getTime() !== r.pickupAt.getTime();
  const bad = periodProblem(next.pickupAt, next.returnAt, { allowPast: !moved });
  if (bad) throw new OrgError(bad.message, 'invalid');
  const changes = describe(r, next, before, after);
  if (!changes.length) throw new OrgError('Nothing changed.', 'invalid');
  const onRent = r.status === 'on_rent';
  if (onRent) {
    const other = changes.filter((c) => !ON_RENT_CHANGES.has(c));
    if (other.length) throw new OrgError(`The car is out: only the return time and branch can change (not ${other.join(', ')}).`, 'invalid');
    if (!r.vehicleId) throw new OrgError('This booking has no car assigned.', 'invalid');
    if (next.returnAt.getTime() < Date.now() - 5 * 60_000) throw new OrgError('The new return time is in the past. Use Return car instead.', 'invalid');
  }

  const drivers = await tx.select().from(reservationDrivers).where(eq(reservationDrivers.reservationId, id)).orderBy(asc(reservationDrivers.sort));
  const confirmed = r.status !== 'held';
  const priced = await priceInTx(tx, {
    classId: next.classId, locationId: next.pickupLocationId, pickupAt: next.pickupAt, returnAt: next.returnAt, pickupKind: r.pickupKind, channel: r.channel,
    drivers: drivers.map((d) => ({ age: d.age, primary: d.role === 'primary', resident: d.resident, licenceCountry: d.licenceCountry })), ...after, stage: confirmed ? 'confirm' : 'search',
  });
  if (priced.outcome.decision === 'deny') throw new OrgError(priced.outcome.denies.map((d) => d.reason).join('; '), 'invalid');
  // A confirmed booking whose change a rule sends to a manager: ask, unless this is the approved change.
  const needsApproval = confirmed && priced.outcome.approvals.length && !v.viaApproval ? priced.outcome.approvals.map((a) => a.reason) : null;
  const [h] = await tx.select({ number: schema.orders.number, total: schema.orders.totalCents, currency: schema.orders.currency }).from(schema.orders).where(eq(schema.orders.id, id)).limit(1);
  const preview = {
    changes, previousTotal: h!.total, total: priced.quote.total.amount, currency: priced.currency, className: priced.className,
    lines: priced.quote.lines.map((l) => ({ label: l.label, amount: l.amount.amount })), deposit: priced.quote.deposit.amount, warnings: priced.outcome.warnings.map((w) => w.message),
    needsApproval,
  };

  if (needsApproval && !v.dryRun) {
    const money = (n: number) => `${priced.currency} ${toMajorString({ amount: n, currency: priced.currency })}`;
    const change = { pickupAt: next.pickupAt.toISOString(), returnAt: next.returnAt.toISOString(), classId: next.classId, pickupLocationId: next.pickupLocationId, returnLocationId: next.returnLocationId, ...after };
    const { approval, created } = await requestApproval(tx, tenantId, actor, {
      kind: 'rule',
      subject: { type: 'cars.reservation.change', id },
      title: `Change ${h!.number} · ${changes.join(', ')}`,
      reason: needsApproval.join(' · '),
      locationId: next.pickupLocationId,
      command: { name: 'cars.ModifyReservation.v1', payload: { reservationId: id, change } },
      evidence: [
        { label: 'Change', value: changes.join(', ') },
        { label: 'Car class', value: priced.className },
        { label: 'Total', value: `${money(h!.total)} → ${money(priced.quote.total.amount)}` },
      ],
      requestedBy: { kind: actor.type === 'ai' ? 'agent' : 'user', id: actor.userId ?? null },
      requiredRole: 'manager',
    });
    if (!created) throw new OrgError(`A change to this booking is already waiting for approval (${approval.number}). Decide that one first.`, 'conflict');
    await audit(tx, tenantId, actor, { type: 'cars.reservation', id }, 'cars.reservation_change_requested', { approval: approval.number, changes, reasons: needsApproval });
    return { preview, saved: false as const, approvalId: approval.id, approvalNumber: approval.number };
  }

  // Capacity: give back this booking's car and take one again for the new times and class.
  const timesOrClass = changes.some((c) => c === 'pick-up time' || c === 'return time' || c === 'car class');
  if (timesOrClass) {
    await tx.update(holds).set({ active: false }).where(and(eq(holds.reservationId, id), eq(holds.active, true)));
    const overbook = Number(priced.settings['cars.overbooking_pct'] ?? 0);
    const until = new Date(next.returnAt.getTime() + v.turnaroundMinutes * 60_000);
    try {
      // On rent: the same car must stay free for the extra time (the exclusion constraint checks it).
      await tx.transaction((sp) => sp.execute(sql`select cars.place_hold(${id}::uuid, ${next.classId}::uuid, ${onRent ? r.vehicleId : null}::uuid, ${next.pickupAt.toISOString()}::timestamptz, ${until.toISOString()}::timestamptz, ${overbook}::int)`));
    } catch (e) {
      if (pgError(e)?.hint === 'sold_out') throw new SoldOutError();
      if ((e as { cause?: { code?: string } })?.cause?.code === '23P01') throw new OrgError('This car is booked by another customer right after; it cannot be extended that long. Shorten the extension, or swap the car at the branch.', 'conflict');
      throw e;
    }
  }
  if (v.dryRun) return { preview, saved: false as const };

  // A car assigned for the old class or times is unassigned (C5 assigns again).
  const keepCar = onRent || !timesOrClass;
  await tx.update(reservations).set({
    classId: next.classId, pickupAt: next.pickupAt, returnAt: next.returnAt, pickupLocationId: next.pickupLocationId, returnLocationId: next.returnLocationId,
    vehicleId: keepCar ? r.vehicleId : null, bookedAs: keepCar ? r.bookedAs : 'class',
    quote: storedQuote(priced, after) as never,
    ...(confirmed ? { policySnapshot: priced.snapshot as never, snapshotHash: priced.snapshot.hash } : {}),
    updatedAt: new Date(), version: sql`${reservations.version} + 1` as never,
  }).where(eq(reservations.id, id));
  await tx.update(schema.orders).set({
    totalCents: priced.quote.total.amount, taxCents: priced.quote.tax.amount, eventStartsAt: next.pickupAt, eventEndsAt: next.returnAt, locationId: next.pickupLocationId,
  } as never).where(eq(schema.orders.id, id));

  // Invoiced and the price or lines changed: credit what is left on the old invoice, issue a new one.
  let invoiceNumber: string | null = null;
  let creditNoteNumber: string | null = null;
  const docs = await tx.select().from(schema.issuedDocuments).where(eq(schema.issuedDocuments.orderId, id));
  if (confirmed && openInvoice(docs)) {
    const cn = await creditInvoiceTx(tx, tenantId, actor, id, `Booking changed: ${changes.join(', ')}`);
    creditNoteNumber = cn?.number ?? null;
    invoiceNumber = (await issueInvoiceTx(tx, tenantId, actor, id)).number;
  }
  // New dates or class can change which documents are needed and whether they are valid long enough.
  await refreshBookingDrivers(tx, id);
  await appendEvent(tx, tenantId, ReservationModified, {
    key: `cars.reservation:${id}`,
    actor: { kind: actor.type === 'ai' ? 'agent' : actor.type === 'user' ? 'user' : 'system', id: actor.userId ?? null },
    payload: {
      reservationId: id, number: h!.number, classId: next.classId, pickupAt: next.pickupAt.toISOString(), returnAt: next.returnAt.toISOString(),
      total: priced.quote.total.amount, previousTotal: h!.total, currency: priced.currency, changes, invoiceNumber, creditNoteNumber,
    },
  });
  const [cls] = await tx.select({ name: vehicleClasses.name }).from(vehicleClasses).where(eq(vehicleClasses.id, r.classId)).limit(1);
  await audit(tx, tenantId, actor, { type: 'cars.reservation', id }, 'cars.reservation_modified', {
    changes, from: { pickupAt: r.pickupAt, returnAt: r.returnAt, class: cls?.name, total: h!.total, ...before }, to: { pickupAt: next.pickupAt, returnAt: next.returnAt, class: priced.className, total: priced.quote.total.amount, ...after },
    invoiceNumber, creditNoteNumber,
  });
  return { preview, saved: true as const, invoiceNumber, creditNoteNumber };
}

/** After a manager approves a change in the inbox: apply it now (prices and capacity are checked again). */
export async function completeApprovedChange(db: Db, tenantId: string, actor: Actor, payload: { reservationId: string; change: Record<string, unknown> }) {
  return modifyReservation(db, tenantId, actor, payload.reservationId, { ...(payload.change as ModifyInput), dryRun: false, viaApproval: true });
}

/** Change a booking (or, with dryRun, price the change and check the car is free without saving). */
export async function modifyReservation(db: Db, tenantId: string, actor: Actor, id: string, raw: ModifyInput) {
  const v = modifyInput.parse(raw);
  if (!v.dryRun) return withTenant(db, tenantId, (tx) => modifyTx(tx, tenantId, actor, id, v), CARS);
  // Preview: run the whole change, then roll it back.
  const out: { value?: Awaited<ReturnType<typeof modifyTx>> } = {};
  await withTenant(db, tenantId, async (tx) => {
    out.value = await modifyTx(tx, tenantId, actor, id, v);
    throw new PreviewRollback();
  }, CARS).catch((e) => {
    if (!(e instanceof PreviewRollback)) throw e;
  });
  return out.value!;
}

class PreviewRollback extends Error {}
