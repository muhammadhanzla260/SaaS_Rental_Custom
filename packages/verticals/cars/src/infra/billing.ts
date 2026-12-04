/**
 * Money for a car booking (C3): the tax invoice from the locked quote, rental payments, the security
 * deposit by the workspace's deposit method, and the credit note when a booking is cancelled.
 * The shared commerce context does the posting; this module decides what a car booking needs.
 *
 *   card_hold        authorise the deposit on the card, release (void) after return
 *   charge_refund    charge the deposit, refund it after return
 *   surcharge / none no deposit is taken
 * A hold is used only when the gateway can keep it for the whole rental plus the release window;
 * otherwise the deposit is charged and refunded instead.
 */
import { and, eq, inArray, sql } from 'drizzle-orm';
import { appendEvent, audit, issueDocument, OrgError, orderDocuments, reconcileOrder, schema, withTenant, type Actor, type Db, type Tx, type PricedLine } from '@rental/db';
import { ReservationDepositReleased } from '../contract/events';
import { applyDeposit, capturePayment, gatewayById, orderPayments, paymentSummary, refundPayment, takePayment, voidPayment } from '@rental/payments';
import { format, money } from '@rental/kernel';
import { priceInTx } from './fleet';
import { inputsOf, type StoredQuote } from './stored-quote';
import { reservationDrivers, reservations, vehicleClasses } from './schema';

const CARS = { verticals: 'cars' as const };
const DAY = 86_400_000;
/** An amount as people read it: AED 297.00, OMR 12.500 (never minor units: QA AM-11). */
const shown = (n: number, currency: string) => format(money(n, currency), 'en-US', { display: 'code' });

const REVENUE: Record<string, schema.LedgerAccount> = { rental: 'revenue:rental', late: 'revenue:rental', protection: 'revenue:rental', discount: 'revenue:rental', extra: 'revenue:fees', fee: 'revenue:fees' };

async function loadBooking(tx: Tx, id: string) {
  const [r] = await tx.select().from(reservations).where(eq(reservations.id, id)).limit(1);
  if (!r) throw new OrgError('Booking not found.', 'not_found');
  const [h] = await tx.select().from(schema.orders).where(eq(schema.orders.id, id)).limit(1);
  const [cls] = await tx.select({ name: vehicleClasses.name }).from(vehicleClasses).where(eq(vehicleClasses.id, r.classId)).limit(1);
  return { r, header: h!, className: cls?.name ?? 'Car', quote: r.quote as StoredQuote | null };
}

/** Current settings for this booking (deposit method, release days, VAT fallback for older bookings). */
async function bookingSettings(tx: Tx, r: typeof reservations.$inferSelect) {
  const drivers = await tx.select().from(reservationDrivers).where(eq(reservationDrivers.reservationId, r.id));
  const priced = await priceInTx(tx, {
    classId: r.classId, locationId: r.pickupLocationId, pickupAt: r.pickupAt, returnAt: r.returnAt, pickupKind: r.pickupKind, channel: r.channel,
    drivers: drivers.map((d) => ({ age: d.age, primary: d.role === 'primary', resident: d.resident, licenceCountry: d.licenceCountry })), ...inputsOf(r), stage: 'confirm',
  });
  return {
    strategy: String(priced.settings['cars.deposit_strategy'] ?? 'card_hold') as 'card_hold' | 'charge_refund' | 'surcharge' | 'none',
    releaseDays: Number(priced.settings['cars.deposit_release_days'] ?? 0),
    vatBp: Number(priced.settings['cars.vat_bp'] ?? 0),
    inclusive: !!priced.settings['cars.prices_include_vat'],
  };
}

async function buyer(tx: Tx, customerId: string) {
  const [c] = await tx.select().from(schema.customers).where(eq(schema.customers.id, customerId)).limit(1);
  const name = c ? [c.firstName, c.lastName].filter(Boolean).join(' ') || c.companyName || 'Customer' : 'Customer';
  return { name, legalName: c?.kind === 'company' ? c.companyName : null, taxId: (c as { taxId?: string | null } | undefined)?.taxId ?? null, email: c?.email ?? null, phone: c?.phone ?? null, address: null };
}

/** The invoice still standing (issued and not fully credited); a changed booking gets a new one. */
export function openInvoice<D extends { id: string; kind: string; gross: number; correctsId: string | null }>(docs: D[]): D | null {
  for (const inv of docs.filter((d) => d.kind === 'tax_invoice').reverse()) {
    const credited = docs.filter((d) => d.kind === 'credit_note' && d.correctsId === inv.id).reduce((s, d) => s + d.gross, 0);
    if (credited < inv.gross) return inv;
  }
  return null;
}

/** What the customer owes before payments: the invoices less credit notes once invoiced, else the quoted total. */
export function owedOf(total: number, docs: { kind: string; gross: number }[]): number {
  const invoiced = docs.filter((d) => d.kind === 'tax_invoice');
  if (!invoiced.length) return total;
  return invoiced.reduce((s, d) => s + d.gross, 0) - docs.filter((d) => d.kind === 'credit_note').reduce((s, d) => s + d.gross, 0);
}

const CONFIRMED = ['confirmed', 'ready', 'on_rent', 'closed'] as const;

/** Issue the booking's tax invoice from its locked quote (once; a repeat returns the one already issued). */
export async function issueInvoiceTx(tx: Tx, tenantId: string, actor: Actor, reservationId: string) {
  {
    const { r, header, className, quote } = await loadBooking(tx, reservationId);
    if (!(CONFIRMED as readonly string[]).includes(r.status)) throw new OrgError('A tax invoice is issued once the booking is confirmed.', 'invalid');
    const docs = await orderDocuments(tx, reservationId);
    const existing = openInvoice(docs);
    if (existing) return existing;
    if (!quote?.lines?.length) throw new OrgError('This booking has no price to invoice.', 'invalid');
    const terms = quote.taxRateBp === undefined ? await bookingSettings(tx, r) : { vatBp: quote.taxRateBp, inclusive: !!quote.taxInclusive };
    const lines: PricedLine[] = quote.lines.map((l) => ({
      code: l.code, label: l.kind === 'rental' ? `${className} · ${l.label}` : l.label, quantity: l.quantity, unit: l.unit?.amount ?? null, amount: l.amount.amount, taxable: l.taxable, revenue: REVENUE[l.kind] ?? 'revenue:rental',
    }));
    const doc = await issueDocument(tx, tenantId, actor, {
      kind: 'tax_invoice', orderId: reservationId, currency: header.currency!, buyer: await buyer(tx, header.customerId), lines, taxRateBp: terms.vatBp, pricesIncludeTax: terms.inclusive,
    });
    if (doc.gross !== quote.total.amount || doc.tax !== quote.tax.amount) {
      throw new OrgError(`Invoice total ${doc.gross} / tax ${doc.tax} does not match the booking (${quote.total.amount} / ${quote.tax.amount}).`, 'invalid');
    }
    return doc;
  }
}

export function issueBookingInvoice(db: Db, tenantId: string, actor: Actor, reservationId: string) {
  return withTenant(db, tenantId, (tx) => issueInvoiceTx(tx, tenantId, actor, reservationId), CARS);
}

/** Everything the booking page shows about money. */
export async function bookingMoney(db: Db, tenantId: string, reservationId: string) {
  const pays = await orderPayments(db, tenantId, reservationId, CARS);
  return withTenant(db, tenantId, async (tx) => {
    const { r, header, quote } = await loadBooking(tx, reservationId);
    const docs = await orderDocuments(tx, reservationId);
    const settings = await bookingSettings(tx, r);
    const sum = paymentSummary(pays);
    const total = header.totalCents;
    const credited = docs.filter((d) => d.kind === 'credit_note').reduce((s, d) => s + d.gross, 0);
    const deposit = quote?.deposit?.amount ?? 0;
    const depositNeeded = settings.strategy === 'card_hold' || settings.strategy === 'charge_refund' ? deposit : 0;
    const depositSecured = depositNeeded === 0 || sum.depositHeld + sum.depositCharged >= depositNeeded;
    const rec = await reconcileOrder(tx, reservationId);
    return {
      currency: header.currency!, total, credited, owed: owedOf(total, docs), paid: sum.paid, balance: Math.max(0, owedOf(total, docs) - sum.paid), refunded: sum.refunded,
      deposit: { amount: depositNeeded, strategy: settings.strategy, held: sum.depositHeld, charged: sum.depositCharged, secured: depositSecured, releaseDays: settings.releaseDays },
      payments: pays, documents: docs, reconciled: rec.ok, checks: rec.checks, status: r.status,
    };
  }, CARS);
}

/**
 * What is left to pay, read inside a transaction that holds the order lock (see takePayment.guard).
 * Card payments still in flight (pending, 3-D Secure, authorised) count as paid so two at once cannot both fit.
 */
async function balanceInTx(tx: Tx, reservationId: string) {
  const [h] = await tx.select({ total: schema.orders.totalCents }).from(schema.orders).where(eq(schema.orders.id, reservationId)).limit(1);
  const docs = await orderDocuments(tx, reservationId);
  const pays = await tx.select().from(schema.gatewayPayments).where(eq(schema.gatewayPayments.orderId, reservationId));
  const recent = Date.now() - 30 * 60_000; // an abandoned card attempt stops blocking after 30 minutes
  const inFlight = pays
    .filter((p) => p.purpose !== 'deposit' && (p.status === 'authorized' || (['pending', 'requires_action'].includes(p.status) && p.createdAt.getTime() > recent)))
    .reduce((s, p) => s + p.amount, 0);
  return owedOf(h?.total ?? 0, docs) - paymentSummary(pays).paid - inFlight;
}

/** Days after the car is due back that a finished booking's customer link keeps working (receipts, review). */
const LINK_DAYS_AFTER_RETURN = 60;
const FINISHED = ['closed', 'cancelled', 'expired', 'declined', 'no_show'];

/**
 * A finished, settled booking's link stops working 60 days after the return date, so an old link
 * no longer shows the customer's ID documents, address and phone (QA JG-08). A booking that still
 * owes money keeps its link, so the customer can pay.
 */
export async function bookingLinkExpired(db: Db, tenantId: string, reservationId: string, now = new Date()): Promise<boolean> {
  const [r] = await withTenant(db, tenantId, (tx) => tx.select({ status: reservations.status, returnAt: reservations.returnAt }).from(reservations).where(eq(reservations.id, reservationId)).limit(1), CARS);
  if (!r) return true;
  if (!FINISHED.includes(r.status) || r.returnAt.getTime() > now.getTime() - LINK_DAYS_AFTER_RETURN * DAY) return false;
  return (await bookingMoney(db, tenantId, reservationId)).balance <= 0;
}

export type PayInput = { reservationId: string; method: 'card' | 'cash' | 'bank_transfer'; amount: number; source?: string; idempotencyKey: string };

/** Take a rental payment (all or part of what is left). */
export async function payBooking(db: Db, tenantId: string, actor: Actor, input: PayInput) {
  const m = await bookingMoney(db, tenantId, input.reservationId);
  if (['expired', 'declined', 'cancelled', 'no_show'].includes(m.status)) throw new OrgError('This booking is closed; it cannot take a payment.', 'invalid');
  if (input.amount > m.balance) throw new OrgError(m.balance === 0 ? 'This booking is already paid.' : `Only ${shown(m.balance, m.currency)} is left to pay.`, 'invalid');
  return takePayment(db, tenantId, actor, {
    orderId: input.reservationId, purpose: 'rental', method: input.method, kind: 'charge', amount: input.amount, source: input.source, idempotencyKey: input.idempotencyKey,
    guard: async (tx) => {
      const left = Math.max(0, await balanceInTx(tx, input.reservationId));
      if (input.amount > left) throw new OrgError(left === 0 ? 'This booking is already paid.' : `Only ${shown(left, m.currency)} is left to pay.`, 'conflict');
    },
  }, CARS);
}

/** Secure the security deposit by the workspace's deposit method. */
export async function secureDeposit(db: Db, tenantId: string, actor: Actor, input: { reservationId: string; method: 'card' | 'cash'; source?: string; idempotencyKey: string }) {
  const m = await bookingMoney(db, tenantId, input.reservationId);
  if (!['held', 'pending_approval', 'confirmed', 'ready', 'on_rent'].includes(m.status)) throw new OrgError('A deposit is taken before the car is back; this booking is ' + m.status.replace('_', ' ') + '.', 'invalid');
  if (m.deposit.amount === 0) throw new OrgError('This booking needs no deposit.', 'invalid');
  if (m.deposit.secured) throw new OrgError('The deposit is already secured.', 'invalid');
  const { r } = await withTenant(db, tenantId, (tx) => loadBooking(tx, input.reservationId), CARS);
  const releaseAfter = new Date(r.returnAt.getTime() + m.deposit.releaseDays * DAY);
  // QA JG-21: only a card deposit needs the card gateway. Cash is recorded as received (manual), so a
  // business without card payments can still secure a deposit at the counter.
  const holdFits = input.method === 'card' && (releaseAfter.getTime() - Date.now()) / DAY <= gatewayById('test').capabilities.maxHoldDays;
  const kind = input.method === 'card' && m.deposit.strategy === 'card_hold' && holdFits ? 'hold' : 'charge';
  return takePayment(db, tenantId, actor, {
    orderId: input.reservationId, purpose: 'deposit', method: input.method, kind, amount: m.deposit.amount - m.deposit.held - m.deposit.charged, source: input.source,
    idempotencyKey: input.idempotencyKey, releaseAfter: releaseAfter.toISOString().slice(0, 10),
  }, CARS);
}

/** Release a deposit in full: void a card hold, or refund a charged deposit. */
export async function releaseDeposit(db: Db, tenantId: string, actor: Actor, paymentId: string, idempotencyKey: string) {
  const released = await releaseDepositOnly(db, tenantId, actor, paymentId, idempotencyKey);
  // Tell the customer what came back and how (the most asked question after a rental).
  await withTenant(db, tenantId, async (tx) => {
    const [h] = await tx.select({ number: schema.orders.number }).from(schema.orders).where(eq(schema.orders.id, released.orderId)).limit(1);
    const amount = released.status === 'voided' ? released.amount : released.refunded;
    const how = released.status === 'voided' ? 'hold_cancelled' : released.method === 'card' ? 'refund_card' : released.method === 'bank_transfer' ? 'refund_bank' : 'refund_cash';
    await appendEvent(tx, tenantId, ReservationDepositReleased, {
      key: `cars.reservation:${released.orderId}`, actor: { kind: actor.type === 'user' ? 'user' : 'system', id: actor.userId ?? null },
      payload: { reservationId: released.orderId, number: h!.number, paymentId: released.id, amount, currency: released.currency, how, applied: released.applied },
    });
  }, CARS);
  return released;
}

async function releaseDepositOnly(db: Db, tenantId: string, actor: Actor, paymentId: string, idempotencyKey: string) {
  const pays = await withTenant(db, tenantId, (tx) => tx.select().from(schema.gatewayPayments).where(and(eq(schema.gatewayPayments.id, paymentId), eq(schema.gatewayPayments.purpose, 'deposit'))).limit(1), CARS);
  const p = pays[0];
  if (!p) throw new OrgError('Deposit not found.', 'not_found');
  if (p.status === 'authorized') return voidPayment(db, tenantId, actor, p.id, CARS);
  const left = p.captured - p.refunded - p.applied;
  if (left <= 0) throw new OrgError('Nothing is left of this deposit to release.', 'invalid');
  return (await refundPayment(db, tenantId, actor, { paymentId: p.id, amount: left, reason: 'Deposit released', idempotencyKey }, CARS)).payment;
}

/**
 * Pay what the customer owes from their security deposit (return charges). A card hold is captured for
 * the amount needed (the rest of the hold is released by the bank); a charged or cash deposit is applied.
 */
export async function payFromDeposit(db: Db, tenantId: string, actor: Actor, reservationId: string) {
  const m = await bookingMoney(db, tenantId, reservationId);
  if (m.balance <= 0) throw new OrgError('Nothing is owed on this booking.', 'invalid');
  let need = m.balance;
  const applied: { amount: number; receipt: string }[] = [];
  const cap = (tx: Tx) => balanceInTx(tx, reservationId);
  // A parallel call may have paid the balance already: then stop instead of paying it twice.
  const applyOnce = async (paymentId: string, amount: number) => {
    try {
      const r = await applyDeposit(db, tenantId, actor, paymentId, amount, CARS, cap);
      return { amount: r.amount, receiptNumber: r.receiptNumber };
    } catch (e) {
      if (e instanceof OrgError && e.message === 'Nothing is owed on this booking.') return null;
      throw e;
    }
  };
  for (const p of m.payments.filter((x) => x.purpose === 'deposit')) {
    if (need <= 0) break;
    if (p.status === 'authorized') {
      const take = Math.min(need, p.amount);
      const captured = await capturePayment(db, tenantId, actor, p.id, take, CARS);
      const r = await applyOnce(captured.id, take);
      if (!r) break;
      applied.push({ amount: r.amount, receipt: r.receiptNumber });
      need -= r.amount;
    } else if (['succeeded', 'partially_refunded'].includes(p.status)) {
      const left = p.captured - p.refunded - p.applied;
      if (left <= 0) continue;
      const r = await applyOnce(p.id, Math.min(need, left));
      if (!r) break;
      applied.push({ amount: r.amount, receipt: r.receiptNumber });
      need -= r.amount;
    }
  }
  if (!applied.length) throw new OrgError((await bookingMoney(db, tenantId, reservationId)).balance <= 0 ? 'Nothing is owed on this booking.' : 'There is no deposit left to pay from.', 'invalid');
  return { applied, stillOwed: need };
}

/** Keep part of a card-hold deposit (damage, fuel): capture that much; the rest of the hold is released by the gateway. */
export async function keepFromDeposit(db: Db, tenantId: string, actor: Actor, paymentId: string, amount: number) {
  return capturePayment(db, tenantId, actor, paymentId, amount, CARS);
}

export { refundPayment as refundBookingPayment };

/** Credit the whole invoice (a cancelled booking). Refunds are a separate, deliberate step. */
export async function creditInvoiceTx(tx: Tx, tenantId: string, actor: Actor, reservationId: string, reason: string) {
  {
    const docs = await orderDocuments(tx, reservationId);
    const inv = openInvoice(docs);
    if (!inv) return null;
    const credited = docs.filter((d) => d.kind === 'credit_note' && d.correctsId === inv.id).reduce((s, d) => s + d.gross, 0);
    if (credited >= inv.gross) return null;
    const left = inv.gross - credited;
    // Credit the invoice line by line when nothing was credited yet, otherwise one line for what is left.
    const lines: PricedLine[] = credited === 0
      ? inv.lines.map((l) => ({ code: l.code, label: l.label, quantity: l.quantity, unit: l.unit, amount: inv.pricesIncludeTax ? l.gross : l.net, taxable: l.taxable, revenue: REVENUE[l.code === 'DISCOUNT' ? 'discount' : 'rental'] }))
      : [{ code: 'CREDIT', label: `Credit · ${reason}`, quantity: 1, unit: null, amount: inv.pricesIncludeTax ? left : Math.round((left * 10_000) / (10_000 + inv.taxRateBp)), taxable: inv.taxRateBp > 0 }];
    const doc = await issueDocument(tx, tenantId, actor, { kind: 'credit_note', orderId: reservationId, currency: inv.currency, buyer: inv.buyer, lines, taxRateBp: inv.taxRateBp, pricesIncludeTax: inv.pricesIncludeTax, correctsId: inv.id });
    await audit(tx, tenantId, actor, { type: 'cars.reservation', id: reservationId }, 'cars.reservation_credited', { creditNote: doc.number, reason });
    return doc;
  }
}

export function creditBookingInvoice(db: Db, tenantId: string, actor: Actor, reservationId: string, reason: string) {
  return withTenant(db, tenantId, (tx) => creditInvoiceTx(tx, tenantId, actor, reservationId, reason), CARS);
}

/** Dispute evidence pack: the facts a card scheme asks for, from the record (C3 baseline; photos and signatures join in C4/C5). */
export async function disputeEvidence(db: Db, tenantId: string, reservationId: string) {
  const money = await bookingMoney(db, tenantId, reservationId);
  return withTenant(db, tenantId, async (tx) => {
    const { r, header, className } = await loadBooking(tx, reservationId);
    const drivers = await tx.select().from(reservationDrivers).where(eq(reservationDrivers.reservationId, reservationId));
    const trail = await tx.select().from(schema.auditLog).where(and(eq(schema.auditLog.entityId, reservationId), inArray(schema.auditLog.entityType, ['cars.reservation']))).limit(200);
    return {
      booking: { number: header.number, status: r.status, className, pickupAt: r.pickupAt, returnAt: r.returnAt, channel: r.channel, confirmedAt: r.confirmedAt, termsHash: r.snapshotHash },
      drivers: drivers.map((d) => ({ name: d.fullName, age: d.age, licenceCountry: d.licenceCountry, verified: d.verified })),
      payments: money.payments.map((p) => ({ amount: p.amount, captured: p.captured, refunded: p.refunded, currency: p.currency, status: p.status, card: p.cardLast4 ? `${p.cardBrand} •••• ${p.cardLast4} (${p.cardCountry ?? '?'})` : null, threeDs: p.threeDs, at: p.createdAt, receipt: p.receiptNumber })),
      documents: money.documents.map((d) => ({ kind: d.kind, number: d.number, gross: d.gross, issuedAt: d.issuedAt, hash: d.contentHash })),
      trail: trail.map((a) => ({ at: a.at, action: a.action })),
    };
  }, CARS);
}

export type BookingDocumentRow = { id: string; kind: 'tax_invoice' | 'credit_note' | 'receipt'; number: string; issuedAt: Date; gross: number; tax: number; currency: string; buyer: string; bookingId: string; bookingNumber: string };

/** Tax invoices, credit notes and receipts across car bookings, newest first (keyset by issue time). */
export async function listBookingDocuments(db: Db, tenantId: string, opts: { kind?: 'tax_invoice' | 'credit_note' | 'receipt'; q?: string; before?: Date; limit?: number } = {}) {
  const limit = Math.min(Math.max(opts.limit ?? 50, 1), 200);
  const q = opts.q?.trim().slice(0, 60);
  return withTenant(db, tenantId, async (tx) => {
    const rows = (await tx.execute(sql`
      select d.id, d.kind, d.number, d.issued_at, d.gross, d.tax, d.currency, d.buyer->>'name' as buyer, o.id as booking_id, o.number as booking_number
      from issued_documents d join orders o on o.tenant_id = d.tenant_id and o.id = d.order_id and o.vertical = 'cars'
      where true
        ${opts.kind ? sql`and d.kind = ${opts.kind}` : sql``}
        ${opts.before ? sql`and d.issued_at < ${opts.before.toISOString()}::timestamptz` : sql``}
        ${q ? sql`and (d.number ilike ${`%${q}%`} or o.number ilike ${`%${q}%`} or d.buyer->>'name' ilike ${`%${q}%`})` : sql``}
      order by d.issued_at desc limit ${limit}`)) as unknown as { id: string; kind: BookingDocumentRow['kind']; number: string; issued_at: Date; gross: string; tax: string; currency: string; buyer: string; booking_id: string; booking_number: string }[];
    return rows.map((r): BookingDocumentRow => ({
      id: r.id, kind: r.kind, number: r.number, issuedAt: new Date(r.issued_at), gross: Number(r.gross), tax: Number(r.tax), currency: r.currency, buyer: r.buyer, bookingId: r.booking_id, bookingNumber: r.booking_number,
    }));
  }, CARS);
}
