/**
 * Car booking emails (pulled forward from C4): booking confirmed, payment receipt, booking cancelled.
 * Domain events from the outbox become queued messages on the shared queue (one per key, so an event
 * handled twice never sends twice), sent through the workspace's own mail settings by the dispatcher.
 * The booking summary is formatted here, in the booking's currency and branch time zone, and stored
 * on the message, so the email says exactly what was true when it was queued.
 */
import { and, eq } from 'drizzle-orm';
import { format, money, type EventEnvelope } from '@rental/kernel';
import { enqueueOrderMessage, PaymentReceived, schema, subscribe, type Tx } from '@rental/db';
import { ReservationCancelled, ReservationConfirmed, ReservationModified } from '../contract/events';
import { owedOf } from './billing';
import type { StoredQuote } from './stored-quote';
import { reservations, vehicleClasses } from './schema';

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
  const paid = pays.filter((p) => p.purpose !== 'deposit' && (PAID_STATUSES as readonly string[]).includes(p.status)).reduce((s, p) => s + p.captured - p.refunded, 0);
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
async function both(tx: Tx, tenantId: string, orderId: string, type: 'car_confirmed' | 'car_modified' | 'car_cancelled', key: string, meta: Record<string, unknown>) {
  await enqueueOrderMessage(tx, tenantId, orderId, type, key, { automatic: false, honourSwitch: true, meta });
  if (await smsOn(tx)) await enqueueOrderMessage(tx, tenantId, orderId, type, `${key}:sms`, { automatic: false, honourSwitch: true, meta, channel: 'sms' });
}

async function onConfirmed(tx: Tx, e: EventEnvelope) {
  const p = ReservationConfirmed.schema.parse(e.payload);
  const b = await bookingFields(tx, e.tenantId, p.reservationId);
  if (!b) return;
  const invoice = b.docs.find((d) => d.kind === 'tax_invoice');
  await both(tx, e.tenantId, p.reservationId, 'car_confirmed', `${p.reservationId}:car_confirmed`, { fields: { ...b.fields, 'invoice.number': invoice?.number ?? '' } });
}

async function onCancelled(tx: Tx, e: EventEnvelope) {
  const p = ReservationCancelled.schema.parse(e.payload);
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

async function onPayment(tx: Tx, e: EventEnvelope) {
  const p = PaymentReceived.schema.parse(e.payload);
  // Payments on other verticals' orders are not ours.
  const [r] = await tx.select({ id: reservations.id }).from(reservations).where(and(eq(reservations.id, p.orderId))).limit(1);
  if (!r) return;
  const b = await bookingFields(tx, e.tenantId, p.orderId);
  if (!b) return;
  const how = p.card ? `card ending ${p.card.split(' ').at(-1)}` : p.method === 'cash' ? 'cash' : p.method === 'bank_transfer' ? 'bank transfer' : p.method;
  await enqueueOrderMessage(tx, e.tenantId, p.orderId, 'car_receipt', `${p.paymentId}:car_receipt`, {
    automatic: false, honourSwitch: true,
    meta: {
      gatewayPaymentId: p.paymentId,
      fields: { ...b.fields, 'payment.amount': b.fm(p.amount), 'payment.number': p.receiptNumber ?? '', 'payment.detail': `${p.purpose === 'deposit' ? 'security deposit, ' : ''}${how}` },
    },
  });
}

let registered = false;

/** Register the booking-email subscriber (worker start-up, tests). Safe to call more than once. */
export function registerCarMessages() {
  if (registered) return;
  registered = true;
  subscribe({
    name: 'cars.booking_emails',
    verticals: 'cars',
    events: [ReservationConfirmed.name, ReservationModified.name, ReservationCancelled.name, PaymentReceived.name],
    handle: async (e, { tx }) => {
      if (e.name === ReservationConfirmed.name) return onConfirmed(tx, e);
      if (e.name === ReservationModified.name) return onModified(tx, e);
      if (e.name === ReservationCancelled.name) return onCancelled(tx, e);
      if (e.name === PaymentReceived.name) return onPayment(tx, e);
    },
  });
}
