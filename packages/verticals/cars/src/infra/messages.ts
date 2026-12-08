/**
 * Car booking emails (pulled forward from C4): booking confirmed, payment receipt, booking cancelled.
 * Domain events from the outbox become queued messages on the shared queue (one per key, so an event
 * handled twice never sends twice), sent through the workspace's own mail settings by the dispatcher.
 * The booking summary is formatted here, in the booking's currency and branch time zone, and stored
 * on the message, so the email says exactly what was true when it was queued.
 */
import { and, eq, inArray, notInArray, sql } from 'drizzle-orm';
import { format, money, type EventEnvelope } from '@rental/kernel';
import { addDays, CAR_REMINDER_TYPES, parsePreferences, resolveMessaging, utcToWallTime, wallTimeToUtc } from '@rental/core';
import { enqueueOrderMessage, PaymentReceived, registerFieldResolver, schema, withTenant, type Db, type Tx } from '@rental/db';
import { subscribe } from '@rental/platform';
import { agreementInTx } from './agreement';
import { kycInTx } from './kyc';
import { ReservationCancelled, ReservationConfirmed, ReservationDepositReleased, ReservationHandedOver, ReservationModified, ReservationReturned } from '../contract/events';
import { owedOf } from './billing';
import type { StoredQuote } from './stored-quote';
import { inspections, reservations, vehicleClasses, vehicleModels, vehicles } from './schema';

const PAID_STATUSES = ['succeeded', 'partially_refunded', 'refunded'] as const;
/** Only bookings the customer was told about get a cancellation email (not a hold released at the counter). */
const TOLD = new Set(['confirmed', 'ready', 'pending_approval']);

async function bookingFields(tx: Tx, tenantId: string, reservationId: string) {
  const [r] = await tx.select().from(reservations).where(eq(reservations.id, reservationId)).limit(1);
  if (!r) return null;
  const [h] = await tx.select().from(schema.orders).where(eq(schema.orders.id, reservationId)).limit(1);
  const [t] = await tx.select({ locale: schema.tenants.locale, timezone: schema.tenants.timezone }).from(schema.tenants).where(eq(schema.tenants.id, tenantId)).limit(1);
  const [loc] = await tx.select({ name: schema.locations.name, timezone: schema.locations.timezone }).from(schema.locations).where(eq(schema.locations.id, r.pickupLocationId)).limit(1);
  const [cls] = await tx.select({ name: vehicleClasses.name, example: vehicleClasses.example }).from(vehicleClasses).where(eq(vehicleClasses.id, r.classId)).limit(1);
  const pays = await tx.select().from(schema.gatewayPayments).where(eq(schema.gatewayPayments.orderId, reservationId));
  const docs = await tx.select().from(schema.issuedDocuments).where(eq(schema.issuedDocuments.orderId, reservationId));
  const currency = h!.currency ?? 'AED';
  const locale = t?.locale ?? 'en-US';
  const tz = loc?.timezone ?? t?.timezone ?? 'UTC';
  const fm = (n: number) => format(money(n, currency), locale);
  const when = (d: Date) => d.toLocaleString(locale, { timeZone: tz, weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
  const paid = pays.filter((p) => p.purpose !== 'deposit' && (PAID_STATUSES as readonly string[]).includes(p.status)).reduce((s, p) => s + p.captured - p.refunded, 0) + pays.reduce((s, p) => s + p.applied, 0);
  const quote = r.quote as StoredQuote | null;
  return {
    r, docs, paid, currency, fm,
    fields: {
      'booking.number': h!.number,
      'order.number': h!.number,
      'booking.car': cls ? `${cls.name}${cls.example ? ` · ${cls.example}${/or similar/i.test(cls.example) ? '' : ' or similar'}` : ''}` : 'Car',
      'booking.pickup': when(r.pickupAt),
      'booking.return': when(r.returnAt),
      'booking.branch': loc?.name ?? '',
      'booking.deposit': fm(quote?.deposit?.amount ?? 0),
      'order.total': fm(h!.totalCents),
      'order.paid': fm(paid),
      'order.balance': fm(Math.max(0, owedOf(h!.totalCents, docs) - paid)),
    } as Record<string, string>,
  };
}

/** Texts go out only when the workspace has connected an SMS provider (otherwise every booking logs a failure). */
async function smsOn(tx: Tx) {
  const [a] = await tx.select({ provider: schema.smsAccounts.provider, number: schema.smsAccounts.sendingNumber }).from(schema.smsAccounts).limit(1);
  return !!a && a.provider !== 'none' && !!a.number;
}

/** The email, and the text when texts are set up: same facts, same switch, one each per event. */
async function both(tx: Tx, tenantId: string, orderId: string, type: 'car_confirmed' | 'car_modified' | 'car_cancelled' | 'car_handed_over' | 'car_returned' | 'car_deposit_released', key: string, meta: Record<string, unknown>) {
  await enqueueOrderMessage(tx, tenantId, orderId, type, key, { automatic: false, honourSwitch: true, meta });
  if (await smsOn(tx)) await enqueueOrderMessage(tx, tenantId, orderId, type, `${key}:sms`, { automatic: false, honourSwitch: true, meta, channel: 'sms' });
}

async function onConfirmed(tx: Tx, e: EventEnvelope) {
  const p = ReservationConfirmed.schema.parse(e.payload);
  await planReminders(tx, e.tenantId, p.reservationId);
  const b = await bookingFields(tx, e.tenantId, p.reservationId);
  if (!b) return;
  const invoice = b.docs.find((d) => d.kind === 'tax_invoice');
  await both(tx, e.tenantId, p.reservationId, 'car_confirmed', `${p.reservationId}:car_confirmed`, { fields: { ...b.fields, 'invoice.number': invoice?.number ?? '' } });
}

async function onCancelled(tx: Tx, e: EventEnvelope) {
  const p = ReservationCancelled.schema.parse(e.payload);
  await cancelReminders(tx, p.reservationId);
  if (!TOLD.has(p.from)) return;
  const b = await bookingFields(tx, e.tenantId, p.reservationId);
  if (!b) return;
  const cn = b.docs.filter((d) => d.kind === 'credit_note').at(-1);
  const outcome = b.paid > 0
    ? `${cn ? `Credit note ${cn.number} cancels the invoice. ` : ''}You have paid ${b.fm(b.paid)}; any refund goes back to the way you paid.`
    : cn ? `Credit note ${cn.number} cancels the invoice. Nothing was charged.` : 'Nothing was charged.';
  await both(tx, e.tenantId, p.reservationId, 'car_cancelled', `${p.reservationId}:car_cancelled`, { reason: p.reason ?? 'at your request', outcome, fields: { ...b.fields, 'invoice.number': cn?.number ?? '' } });
}

async function onModified(tx: Tx, e: EventEnvelope) {
  const p = ReservationModified.schema.parse(e.payload);
  await planReminders(tx, e.tenantId, p.reservationId);
  const b = await bookingFields(tx, e.tenantId, p.reservationId);
  if (!b || b.r.status === 'held') return; // the customer has not been told about a hold yet
  const diff = p.total - p.previousTotal;
  const money = diff > 0 ? `The new total is ${b.fields['order.total']} (${b.fm(diff)} more). Left to pay: ${b.fields['order.balance']}.`
    : diff < 0 ? `The new total is ${b.fields['order.total']} (${b.fm(-diff)} less).${b.paid > p.total ? ' We will refund the difference to the way you paid.' : ''}`
    : `The total is unchanged at ${b.fields['order.total']}.`;
  const docs = p.invoiceNumber ? ` New tax invoice ${p.invoiceNumber}${p.creditNoteNumber ? ` (credit note ${p.creditNoteNumber} cancels the previous one)` : ''}.` : '';
  // One email per change: the key carries the booking version the change produced.
  await both(tx, e.tenantId, p.reservationId, 'car_modified', `${p.reservationId}:car_modified:v${b.r.version}`, { reason: p.changes.join(', '), outcome: `${money}${docs}`, fields: { ...b.fields, 'invoice.number': p.invoiceNumber ?? '' } });
}

const FUEL = ['empty', '1/8', '1/4', '3/8', 'half', '5/8', '3/4', '7/8', 'full'];

async function onHandedOver(tx: Tx, e: EventEnvelope) {
  const p = ReservationHandedOver.schema.parse(e.payload);
  const b = await bookingFields(tx, e.tenantId, p.reservationId);
  if (!b) return;
  const [ins] = await tx.select({ damage: inspections.damage }).from(inspections).where(eq(inspections.id, p.inspectionId)).limit(1);
  const [car] = await tx.select({ make: vehicleModels.make, model: vehicleModels.model, plate: vehicles.plate, plateCode: vehicles.plateCode })
    .from(vehicles).innerJoin(vehicleModels, and(eq(vehicleModels.tenantId, vehicles.tenantId), eq(vehicleModels.id, vehicles.modelId))).where(eq(vehicles.id, p.vehicleId)).limit(1);
  const plan = (b.r.policySnapshot as { terms?: { plan?: { kmPerDay?: number | null; kmPerMonth?: number | null } } } | null)?.terms?.plan;
  const km = plan?.kmPerDay == null && plan?.kmPerMonth == null ? 'unlimited kilometres' : plan?.kmPerDay != null ? `${plan.kmPerDay} km a day` : `${plan!.kmPerMonth} km a month`;
  const damage = (ins?.damage ?? []).map((d) => `${d.zone} ${d.kind}`).join(', ');
  const [ret] = await tx.select({ name: schema.locations.name }).from(schema.locations).where(eq(schema.locations.id, b.r.returnLocationId)).limit(1);
  await both(tx, e.tenantId, p.reservationId, 'car_handed_over', `${p.reservationId}:car_handed_over`, {
    fields: {
      ...b.fields,
      'booking.vehicle': car ? `${car.make} ${car.model} · ${[car.plateCode, car.plate].filter(Boolean).join(' ')}` : p.plate,
      'booking.km_out': p.odometerKm.toLocaleString('en-US'),
      'booking.fuel_out': FUEL[p.fuelEighths] ?? `${p.fuelEighths}/8`,
      'booking.damage_out': damage || 'none',
      'booking.km_included': km,
      'booking.return_branch': ret?.name ?? b.fields['booking.branch'] ?? '',
    },
  });
}

async function onReturned(tx: Tx, e: EventEnvelope) {
  const p = ReservationReturned.schema.parse(e.payload);
  const b = await bookingFields(tx, e.tenantId, p.reservationId);
  if (!b) return;
  const [ins] = await tx.select({ damage: inspections.damage }).from(inspections).where(eq(inspections.id, p.inspectionId)).limit(1);
  const docs = p.invoiceNumber ? await tx.select().from(schema.issuedDocuments).where(eq(schema.issuedDocuments.number, p.invoiceNumber)).limit(1) : [];
  const lines = (docs[0]?.lines ?? []).map((l) => `${l.label} ${b.fm(l.gross)}`);
  const charges = p.charges > 0
    ? `Return charges (invoice ${p.invoiceNumber}): ${lines.join('; ')}. Total ${b.fm(docs[0]?.gross ?? p.charges)}. Left to pay: ${b.fields['order.balance']}.`
    : 'No return charges. Thank you for bringing it back as agreed.';
  const [loc] = await tx.select({ tz: schema.locations.timezone }).from(schema.locations).where(eq(schema.locations.id, b.r.pickupLocationId)).limit(1);
  const [t] = await tx.select({ locale: schema.tenants.locale, tz: schema.tenants.timezone }).from(schema.tenants).where(eq(schema.tenants.id, e.tenantId)).limit(1);
  const release = p.depositReleaseOn ? new Date(`${p.depositReleaseOn}T12:00:00Z`).toLocaleDateString(t?.locale ?? 'en-US', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }) : '';
  const fields = {
    ...b.fields,
    'booking.km_in': p.kmIn.toLocaleString('en-US'),
    'booking.fuel_in': FUEL[p.fuelIn] ?? `${p.fuelIn}/8`,
    'booking.driven': p.driven.toLocaleString('en-US'),
    'booking.damage_in': (ins?.damage ?? []).map((d) => `${d.zone} ${d.kind}`).join(', ') || 'none',
    'booking.charges': charges,
    'booking.charges_short': p.charges > 0 ? `Return charges: ${b.fm(docs[0]?.gross ?? p.charges)}.` : 'No return charges.',
    'booking.deposit_release': release,
  };
  await both(tx, e.tenantId, p.reservationId, 'car_returned', `${p.reservationId}:car_returned`, { fields });
  // Thank you + review: the next day at 10:00 in the branch's clock.
  const tz = loc?.tz ?? t?.tz ?? 'UTC';
  const at = wallTimeToUtc(addDays(utcToWallTime(new Date(), tz).date, 1), '10:00', tz);
  await enqueueOrderMessage(tx, e.tenantId, p.reservationId, 'car_review', `${p.reservationId}:car_review`, { automatic: false, honourSwitch: true, scheduledFor: at, meta: { fields } });
}

async function onDepositReleased(tx: Tx, e: EventEnvelope) {
  const p = ReservationDepositReleased.schema.parse(e.payload);
  const b = await bookingFields(tx, e.tenantId, p.reservationId);
  if (!b) return;
  const [pay] = await tx.select({ brand: schema.gatewayPayments.cardBrand, last4: schema.gatewayPayments.cardLast4 }).from(schema.gatewayPayments).where(eq(schema.gatewayPayments.id, p.paymentId)).limit(1);
  const card = pay?.last4 ? `your card ending ${pay.last4}` : 'your card';
  const used = p.applied > 0 ? ` (${b.fm(p.applied)} was used for charges on the booking)` : '';
  const back = p.how === 'hold_cancelled' ? `The ${b.fm(p.amount)} hold on ${card} is cancelled${used}`
    : p.how === 'refund_card' ? `${b.fm(p.amount)} is refunded to ${card}${used}`
    : p.how === 'refund_bank' ? `${b.fm(p.amount)} is refunded by bank transfer${used}`
    : `${b.fm(p.amount)} is ready to collect in cash at the branch${used}`;
  const when = p.how === 'hold_cancelled' ? 'Your bank removes the hold within 3 to 7 working days.'
    : p.how === 'refund_card' ? 'Refunds usually show on your statement within 5 to 10 working days.'
    : p.how === 'refund_bank' ? 'Transfers usually arrive within 2 to 3 working days.'
    : 'Bring your ID when you collect it.';
  await both(tx, e.tenantId, p.reservationId, 'car_deposit_released', `${p.paymentId}:car_deposit_released`, { fields: { ...b.fields, 'booking.deposit_back': back, 'booking.deposit_when': when } });
}

async function onPayment(tx: Tx, e: EventEnvelope) {
  const p = PaymentReceived.schema.parse(e.payload);
  // Payments on other verticals' orders are not ours.
  const [r] = await tx.select({ id: reservations.id }).from(reservations).where(and(eq(reservations.id, p.orderId))).limit(1);
  if (!r) return;
  const b = await bookingFields(tx, e.tenantId, p.orderId);
  if (!b) return;
  const how = p.card ? `card ending ${p.card.split(' ').at(-1)}` : p.method === 'cash' ? 'cash' : p.method === 'bank_transfer' ? 'bank transfer' : p.method === 'deposit' ? 'from your security deposit' : p.method;
  await enqueueOrderMessage(tx, e.tenantId, p.orderId, 'car_receipt', `${p.paymentId}:car_receipt`, {
    automatic: false, honourSwitch: true,
    meta: {
      gatewayPaymentId: p.paymentId,
      fields: { ...b.fields, 'payment.amount': b.fm(p.amount), 'payment.number': p.receiptNumber ?? '', 'payment.detail': `${p.purpose === 'deposit' ? 'security deposit, ' : ''}${how}` },
    },
  });
}

// --- reminders -------------------------------------------------------------------------------------

const REMINDER_LIVE: Record<(typeof CAR_REMINDER_TYPES)[number], readonly string[]> = {
  car_pickup_reminder: ['confirmed', 'ready'],
  car_return_reminder: ['confirmed', 'ready', 'on_rent'],
};

/** Cancel a booking's queued reminders, except the ones whose keys are still planned. */
async function cancelReminders(tx: Tx, reservationId: string, keep: string[] = []) {
  await tx.update(schema.messages).set({ status: 'cancelled', lastError: 'Booking changed or cancelled', updatedAt: new Date() }).where(and(
    eq(schema.messages.orderId, reservationId), inArray(schema.messages.type, [...CAR_REMINDER_TYPES]), eq(schema.messages.status, 'queued'),
    keep.length ? notInArray(schema.messages.idempotencyKey, keep) : sql`true`,
  ));
}

/**
 * (Re)plan the pick-up and return reminders from the booking times and the workspace's timing.
 * Keys carry the due time: a changed booking gets new rows and its old queued ones are cancelled.
 */
async function planReminders(tx: Tx, tenantId: string, reservationId: string) {
  const [r] = await tx.select().from(reservations).where(eq(reservations.id, reservationId)).limit(1);
  if (!r || !['confirmed', 'ready', 'on_rent'].includes(r.status)) return cancelReminders(tx, reservationId);
  const [t] = await tx.select({ settings: schema.tenants.settings, tz: schema.tenants.timezone }).from(schema.tenants).where(eq(schema.tenants.id, tenantId)).limit(1);
  const [loc] = await tx.select({ tz: schema.locations.timezone }).from(schema.locations).where(eq(schema.locations.id, r.pickupLocationId)).limit(1);
  const tz = loc?.tz ?? t!.tz;
  const timing = resolveMessaging(parsePreferences(t!.settings).messaging).carReminders;
  const now = Date.now();
  const pickupDay = utcToWallTime(r.pickupAt, tz).date;
  const plans = [
    { type: 'car_pickup_reminder' as const, at: wallTimeToUtc(addDays(pickupDay, -1), timing.pickupAt, tz) },
    { type: 'car_return_reminder' as const, at: new Date(r.returnAt.getTime() - timing.returnHoursBefore * 3_600_000) },
  ].filter((x) => x.at.getTime() > now && (x.type !== 'car_return_reminder' || x.at > r.pickupAt) && (x.type !== 'car_pickup_reminder' || r.status !== 'on_rent'));
  const keys = plans.flatMap((x) => [`${reservationId}:${x.type}:${x.at.toISOString()}`, `${reservationId}:${x.type}:${x.at.toISOString()}:sms`]);
  await cancelReminders(tx, reservationId, keys);
  const texts = await smsOn(tx);
  for (const x of plans) {
    const key = `${reservationId}:${x.type}:${x.at.toISOString()}`;
    await enqueueOrderMessage(tx, tenantId, reservationId, x.type, key, { automatic: false, honourSwitch: true, scheduledFor: x.at, meta: { planned: true } });
    if (texts) await enqueueOrderMessage(tx, tenantId, reservationId, x.type, `${key}:sms`, { automatic: false, honourSwitch: true, scheduledFor: x.at, meta: { planned: true }, channel: 'sms' });
  }
}

/** After the reminder timing changes in Settings: re-plan every upcoming booking's reminders. */
export async function replanCarReminders(db: Db, tenantId: string) {
  return withTenant(db, tenantId, async (tx) => {
    const rows = await tx.select({ id: reservations.id }).from(reservations)
      .where(and(inArray(reservations.status, ['confirmed', 'ready', 'on_rent']), sql`${reservations.returnAt} > now()`));
    for (const r of rows) await planReminders(tx, tenantId, r.id);
    return rows.length;
  }, { verticals: 'cars' });
}

/** Right before a reminder goes: is it still true, and what does the customer still have to do? */
async function reminderFields(db: Db, tenantId: string, message: { type: string; orderId: string | null }) {
  if (!message.orderId) return { skip: 'No booking' };
  return withTenant(db, tenantId, async (tx) => {
    const b = await bookingFields(tx, tenantId, message.orderId!);
    if (!b) return { skip: 'Booking not found' };
    const live = REMINDER_LIVE[message.type as keyof typeof REMINDER_LIVE] ?? [];
    if (!live.includes(b.r.status)) return { skip: `Booking is ${b.r.status.replace('_', ' ')}` };
    const [loc] = await tx.select().from(schema.locations).where(eq(schema.locations.id, b.r.pickupLocationId)).limit(1);
    const [ret] = await tx.select({ name: schema.locations.name }).from(schema.locations).where(eq(schema.locations.id, b.r.returnLocationId)).limit(1);
    const missing: string[] = [];
    for (const d of await kycInTx(tx, b.r.id)) for (const q of d.requirements) if (q.state !== 'verified' && q.state !== 'pending') missing.push(q.label);
    const signed = !!(await agreementInTx(tx, tenantId, b.r.id)).signed;
    const todo = [missing.length ? `send your ${[...new Set(missing)].join(', ')}` : '', signed ? '' : 'sign the rental agreement'].filter(Boolean);
    const locked = (b.r.policySnapshot as { terms?: { settings?: Record<string, unknown> } } | null)?.terms?.settings ?? {};
    const grace = typeof locked['cars.grace_minutes'] === 'number' ? (locked['cars.grace_minutes'] as number) : 29;
    return {
      fields: {
        ...b.fields,
        'booking.address': [loc?.line1, loc?.city].filter(Boolean).join(', '),
        'booking.map_link': loc?.lat != null && loc?.lng != null ? `https://maps.google.com/?q=${loc.lat},${loc.lng}` : '',
        'booking.todo': todo.length ? `Before pick-up: ${todo.join(' and ')} from your booking link, and pick-up takes minutes.` : '',
        'booking.grace': `${grace} minutes`,
        'booking.return_branch': ret?.name ?? b.fields['booking.branch'] ?? '',
      },
    };
  }, { verticals: 'cars' });
}

let registered = false;

/** Register the booking-email subscriber (worker start-up, tests). Safe to call more than once. */
export function registerCarMessages() {
  if (registered) return;
  registered = true;
  registerFieldResolver(CAR_REMINDER_TYPES, (db, tenantId, m) => reminderFields(db, tenantId, m));
  subscribe({
    name: 'cars.booking_emails',
    settings: { 'app.verticals': 'cars' },
    events: [ReservationConfirmed.name, ReservationModified.name, ReservationCancelled.name, ReservationHandedOver.name, ReservationReturned.name, ReservationDepositReleased.name, PaymentReceived.name],
    handle: async (e, { tx }) => {
      if (e.name === ReservationConfirmed.name) return onConfirmed(tx, e);
      if (e.name === ReservationModified.name) return onModified(tx, e);
      if (e.name === ReservationCancelled.name) return onCancelled(tx, e);
      if (e.name === ReservationHandedOver.name) return onHandedOver(tx, e);
      if (e.name === ReservationReturned.name) return onReturned(tx, e);
      if (e.name === ReservationDepositReleased.name) return onDepositReleased(tx, e);
      if (e.name === PaymentReceived.name) return onPayment(tx, e);
    },
  });
}
