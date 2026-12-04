/**
 * C3 exit tests against the real database (restricted app role):
 *   - an AED booking's whole money lifecycle reconciles to the minor unit
 *   - a replayed webhook changes nothing
 *   - an issued invoice cannot be changed (and the ledger cannot be edited or unbalanced)
 */
import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { config } from 'dotenv';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { customerSchema } from '@rental/core';
import { createCustomer, createDb, listLocations, reconcileOrder, recordWebhook, schema, setupOrganization, verifyDocument, withTenant } from '@rental/db';
import { abandonPayment, handleWebhook, signWebhook, takePayment } from '@rental/payments';
import { applyPreset, createModel, createVehicle, listClasses } from './fleet';
import { confirmReservation, holdReservation, cancelReservation } from './reservations';
import { bookingLinkExpired, bookingMoney, creditBookingInvoice, issueBookingInvoice, keepFromDeposit, payBooking, payFromDeposit, refundBookingPayment, releaseDeposit, secureDeposit } from './billing';

config({ path: resolve(import.meta.dirname, '../../../../../.env'), quiet: true });
const app = createDb(process.env.DATABASE_URL!, { max: 10 });
const owner = createDb(process.env.DATABASE_URL_OWNER!, { max: 2 });
const db = app.db;
const run = randomUUID().slice(0, 8);
const actor = { type: 'user' as const, userId: `bill-owner-${run}`, role: 'owner' };
const CARS = { verticals: 'cars' as const };
const SECRET = 'whsec_test_c3';
let tenantId = '';
let locationId = '';
let econ = '';
let customerId = '';

const dubai = (day: number, hh: number) => new Date(Date.UTC(2027, 1, day, hh - 4));
const key = () => randomUUID();

async function confirmedBooking(day: number) {
  const h = await holdReservation(db, tenantId, actor, {
    classId: econ, locationId, customerId, pickupAt: dubai(day, 10), returnAt: dubai(day + 3, 10),
    drivers: [{ age: 35, primary: true, resident: true, licenceCountry: 'AE' }], driverNames: ['Aisha Rahman'],
  } as never);
  const c = await confirmReservation(db, tenantId, actor, h.id);
  expect(c.status).toBe('confirmed');
  expect(c.status === 'confirmed' && c.invoiceNumber).toMatch(/^INV-\d{6}$/); // issued with the confirmation
  return h;
}

const ledgerSums = (orderId: string) =>
  withTenant(db, tenantId, async (tx) => {
    const [r] = (await tx.execute(sql`select coalesce(sum(debit),0)::bigint d, coalesce(sum(credit),0)::bigint c, count(*)::int n from ledger_entries where order_id = ${orderId}::uuid`)) as unknown as [{ d: string; c: string; n: number }];
    return { debit: Number(r.d), credit: Number(r.c), rows: r.n };
  });

beforeAll(async () => {
  await owner.db.insert(schema.users).values({ id: actor.userId, name: 'Bill Owner', email: `bill-${run}@example.test` });
  const t = await setupOrganization(db, { userId: actor.userId }, {
    slug: `bill-${run}`, name: 'Bill Cars', country: 'AE',
    location: { name: 'Marina', code: 'MAR', address: { line1: 'Marina Walk', city: 'Dubai', country: 'AE', lat: 25.08, lng: 55.14 } },
  });
  tenantId = t.id;
  locationId = (await listLocations(db, tenantId))[0]!.id;
  await applyPreset(db, tenantId, actor, 'dubai_standard');
  econ = (await listClasses(db, tenantId)).find((c) => c.code === 'ECON')!.id;
  const m = await createModel(db, tenantId, actor, { classId: econ, make: 'Nissan', model: 'Sunny' });
  for (let i = 1; i <= 4; i++) await createVehicle(db, tenantId, actor, { modelId: m.id, homeLocationId: locationId, plate: `B ${i}` });
  customerId = (await createCustomer(db, tenantId, actor, customerSchema.parse({ firstName: 'Aisha', lastName: 'Rahman', email: `aisha-b-${run}@example.test`, phone: '+971501234567', address: { country: 'AE' } }))).id;
});

afterAll(async () => {
  if (tenantId) {
    await owner.db.execute(sql`delete from audit_log where tenant_id = ${tenantId}::uuid`);
    // The workspace purge must cascade through payments, the ledger and issued documents.
    await owner.db.execute(sql`delete from tenants where id = ${tenantId}::uuid`);
  }
  await owner.db.execute(sql`delete from users where id = ${actor.userId}`);
  await app.client.end();
  await owner.client.end();
});

describe('AED booking money lifecycle (exit: reconciles to the minor unit)', () => {
  it('invoice, card + cash, deposit charged and refunded, part refund, cancel with credit note', async () => {
    const b = await confirmedBooking(10);
    const inv = await issueBookingInvoice(db, tenantId, actor, b.id);
    expect(inv.kind).toBe('tax_invoice');
    expect(inv.number).toMatch(/^INV-\d{6}$/);
    expect(inv.currency).toBe('AED');
    expect(inv.gross).toBe(b.total.amount);
    expect(inv.net + inv.tax).toBe(inv.gross);
    expect(inv.tax).toBeGreaterThan(0); // 5% VAT, prices include VAT
    expect(verifyDocument(inv)).toBe(true);
    // Issuing again returns the same invoice.
    expect((await issueBookingInvoice(db, tenantId, actor, b.id)).id).toBe(inv.id);

    let m = await bookingMoney(db, tenantId, b.id);
    expect(m.balance).toBe(b.total.amount);
    expect(m.reconciled).toBe(true);

    // An odd split so rounding would show: 1 fils short of a third by card, the rest in cash.
    const third = Math.floor(b.total.amount / 3) - 1;
    const card = await payBooking(db, tenantId, actor, { reservationId: b.id, method: 'card', amount: third, source: 'tok_visa', idempotencyKey: key() });
    expect(card.payment.status).toBe('succeeded');
    expect(card.payment.receiptNumber).toMatch(/^RCT-\d{6}$/);
    const cash = await payBooking(db, tenantId, actor, { reservationId: b.id, method: 'cash', amount: b.total.amount - third, idempotencyKey: key() });
    expect(cash.payment.status).toBe('succeeded');
    m = await bookingMoney(db, tenantId, b.id);
    expect(m.balance).toBe(0);
    await expect(payBooking(db, tenantId, actor, { reservationId: b.id, method: 'cash', amount: 1, idempotencyKey: key() })).rejects.toThrow(/left to pay|already paid/);

    // Deposit: the release window (return + 30 days) is longer than a card hold lasts, so it is charged.
    expect(m.deposit.amount).toBeGreaterThan(0);
    const dep = await secureDeposit(db, tenantId, actor, { reservationId: b.id, method: 'card', source: 'tok_visa', idempotencyKey: key() });
    expect(dep.payment.kind).toBe('charge');
    expect(dep.payment.purpose).toBe('deposit');
    m = await bookingMoney(db, tenantId, b.id);
    expect(m.deposit.secured).toBe(true);
    expect(m.paid).toBe(b.total.amount); // the deposit is not rental money

    // Part refund of the card payment (goodwill), then the deposit released in full.
    await refundBookingPayment(db, tenantId, actor, { paymentId: card.payment.id, amount: 1234, reason: 'Goodwill', idempotencyKey: key() }, CARS);
    const released = await releaseDeposit(db, tenantId, actor, dep.payment.id, key());
    expect(released.status).toBe('refunded');

    // Cancel: credit the invoice in full. The customer is now owed what they paid.
    const cx = await cancelReservation(db, tenantId, actor, b.id, 'Customer changed plans');
    expect(cx.creditNote).toMatch(/^CN-\d{6}$/);
    const cn = (await bookingMoney(db, tenantId, b.id)).documents.find((d) => d.kind === 'credit_note');
    expect(cn!.kind).toBe('credit_note');
    expect(cn!.gross).toBe(inv.gross);
    expect(cn!.tax).toBe(inv.tax);
    expect(await creditBookingInvoice(db, tenantId, actor, b.id, 'again')).toBeNull();

    const rec = await withTenant(db, tenantId, (tx) => reconcileOrder(tx, b.id), CARS);
    expect(rec.checks.filter((c) => !c.ok)).toEqual([]);
    expect(rec.balances['cash:gateway']).toBe(third - 1234);
    expect(rec.balances['cash:till']).toBe(b.total.amount - third);
    expect(rec.balances['liability:deposit'] ?? 0).toBe(0);
    expect(rec.balances['tax:vat_payable'] ?? 0).toBe(0); // invoiced and credited
    expect(rec.balances['receivable:customer']).toBe(-(b.total.amount - 1234)); // we owe them
    const s = await ledgerSums(b.id);
    expect(s.debit).toBe(s.credit);
  });

  it('a card hold is captured in part (damage kept), and nothing posts while it is only held', async () => {
    const b = await confirmedBooking(14);
    const before = await ledgerSums(b.id);
    const hold = await takePayment(db, tenantId, actor, { orderId: b.id, purpose: 'deposit', method: 'card', kind: 'hold', amount: 150_000, source: 'tok_visa', idempotencyKey: key() }, CARS);
    expect(hold.payment.status).toBe('authorized');
    expect(hold.payment.holdExpiresAt).not.toBeNull();
    expect((await ledgerSums(b.id)).rows).toBe(before.rows); // a hold moves no money
    expect((await bookingMoney(db, tenantId, b.id)).deposit.held).toBe(150_000);
    const kept = await keepFromDeposit(db, tenantId, actor, hold.payment.id, 42_050);
    expect(kept.status).toBe('succeeded');
    expect(kept.captured).toBe(42_050);
    const rec = await withTenant(db, tenantId, (tx) => reconcileOrder(tx, b.id), CARS);
    expect(rec.ok).toBe(true);
    expect(rec.balances['liability:deposit']).toBe(-42_050);
  });

  it('the same idempotency key never charges twice; a decline records a failure and posts nothing', async () => {
    const b = await confirmedBooking(18);
    const k = key();
    const a = await payBooking(db, tenantId, actor, { reservationId: b.id, method: 'card', amount: 10_000, source: 'tok_visa', idempotencyKey: k });
    const again = await payBooking(db, tenantId, actor, { reservationId: b.id, method: 'card', amount: 10_000, source: 'tok_visa', idempotencyKey: k });
    expect(again.payment.id).toBe(a.payment.id);
    const d = await payBooking(db, tenantId, actor, { reservationId: b.id, method: 'card', amount: 5_000, source: 'tok_decline', idempotencyKey: key() });
    expect(d.payment.status).toBe('failed');
    const m = await bookingMoney(db, tenantId, b.id);
    expect(m.payments).toHaveLength(2);
    expect(m.paid).toBe(10_000);
    expect(m.reconciled).toBe(true);
  });
});

describe('parallel money on one booking (QA JG-01 / JG-04: never pay more than is owed)', () => {
  it('6 parallel cash payments of half the balance: exactly 2 succeed, nothing overpaid', async () => {
    const b = await confirmedBooking(20);
    const m = await bookingMoney(db, tenantId, b.id);
    const half = Math.floor(m.balance / 2);
    const res = await Promise.allSettled(Array.from({ length: 6 }, () => payBooking(db, tenantId, actor, { reservationId: b.id, method: 'cash', amount: half, idempotencyKey: key() })));
    expect(res.filter((r) => r.status === 'fulfilled')).toHaveLength(2);
    const after = await bookingMoney(db, tenantId, b.id);
    expect(after.paid).toBe(half * 2);
    expect(after.paid).toBeLessThanOrEqual(after.owed);
  });

  it('a cash deposit is secured where card payments are off (production without a gateway, QA JG-21)', async () => {
    const b = await confirmedBooking(40);
    const was = { node: process.env.NODE_ENV, test: process.env.PAYMENTS_TEST_MODE };
    (process.env as Record<string, string | undefined>).NODE_ENV = 'production';
    delete process.env.PAYMENTS_TEST_MODE;
    try {
      await expect(secureDeposit(db, tenantId, actor, { reservationId: b.id, method: 'card', source: 'tok_visa', idempotencyKey: key() })).rejects.toThrow(/Card payments are not switched on/);
      const dep = await secureDeposit(db, tenantId, actor, { reservationId: b.id, method: 'cash', idempotencyKey: key() });
      expect(dep.payment.status).toBe('succeeded');
      expect((await bookingMoney(db, tenantId, b.id)).deposit.secured).toBe(true);
    } finally {
      (process.env as Record<string, string | undefined>).NODE_ENV = was.node;
      if (was.test !== undefined) process.env.PAYMENTS_TEST_MODE = was.test;
    }
  });

  it('5 parallel pay-from-deposit calls apply the balance once; the receivable never goes negative', async () => {
    const b = await confirmedBooking(24);
    await secureDeposit(db, tenantId, actor, { reservationId: b.id, method: 'cash', idempotencyKey: key() });
    const before = await bookingMoney(db, tenantId, b.id);
    const res = await Promise.allSettled(Array.from({ length: 5 }, () => payFromDeposit(db, tenantId, actor, b.id)));
    expect(res.some((r) => r.status === 'fulfilled')).toBe(true);
    const after = await bookingMoney(db, tenantId, b.id);
    const depositUsed = Math.min(before.balance, before.deposit.charged);
    expect(after.paid).toBe(depositUsed);
    expect(after.paid).toBeLessThanOrEqual(after.owed);
    const receipts = after.documents.filter((d) => d.kind === 'receipt' && d.lines.some((l: { code: string }) => l.code === 'deposit_applied'));
    expect(receipts.reduce((s, d) => s + d.gross, 0)).toBe(depositUsed);
  });
});

describe('car/event separation (QA JG-06)', () => {
  it('from the event scope a car booking has no documents, ledger, payments, drivers or reservation, and nothing can be written to it', async () => {
    const b = await confirmedBooking(28);
    await payBooking(db, tenantId, actor, { reservationId: b.id, method: 'cash', amount: 1_000, idempotencyKey: key() });
    const count = (scope?: { verticals: 'cars' | 'all' }) => withTenant(db, tenantId, async (tx) => {
      const [r] = (await tx.execute(sql`select
        (select count(*) from issued_documents where order_id = ${b.id}::uuid)::int docs,
        (select count(*) from ledger_entries where order_id = ${b.id}::uuid)::int ledger,
        (select count(*) from gateway_payments where order_id = ${b.id}::uuid)::int pays,
        (select count(*) from gateway_refunds)::int refunds,
        (select count(*) from cars.reservation_drivers where reservation_id = ${b.id}::uuid)::int drivers,
        (select count(*) from cars.reservations where id = ${b.id}::uuid)::int res`)) as unknown as [Record<string, number>];
      return r;
    }, scope);
    const cars = await count(CARS);
    expect(cars.docs).toBeGreaterThan(0);
    expect(cars.ledger).toBeGreaterThan(0);
    expect(cars.pays).toBeGreaterThan(0);
    expect(cars.res).toBe(1);
    expect(await count()).toEqual({ docs: 0, ledger: 0, pays: 0, refunds: 0, drivers: 0, res: 0 });
    const write = await withTenant(db, tenantId, (tx) =>
      tx.execute(sql`insert into gateway_payments (tenant_id, order_id, gateway, purpose, method, kind, amount, currency, idempotency_key) values (${tenantId}::uuid, ${b.id}::uuid, 'manual', 'rental', 'cash', 'charge', 1, 'AED', ${key()})`),
    ).then(() => 'written', (e: { cause?: { message?: string } }) => e.cause?.message ?? 'refused');
    expect(write).toMatch(/row-level security/);
  });
});

describe('a card attempt left at the bank check (QA AM-10)', () => {
  it('can be cancelled, then the booking is paid; cancelling a booking closes any attempt still waiting', async () => {
    const b = await confirmedBooking(16);
    const m = await bookingMoney(db, tenantId, b.id);
    const stuck = await payBooking(db, tenantId, actor, { reservationId: b.id, method: 'card', amount: m.balance, source: 'tok_3ds', idempotencyKey: key() });
    expect(stuck.payment.status).toBe('requires_action');
    // While it waits, it counts as in flight: a second full payment is refused.
    await expect(payBooking(db, tenantId, actor, { reservationId: b.id, method: 'cash', amount: m.balance, idempotencyKey: key() })).rejects.toThrow(/already paid|left to pay/);
    expect((await abandonPayment(db, tenantId, actor, stuck.payment.id, 'walked away', CARS)).status).toBe('failed');
    await payBooking(db, tenantId, actor, { reservationId: b.id, method: 'cash', amount: m.balance, idempotencyKey: key() });
    expect((await bookingMoney(db, tenantId, b.id)).balance).toBe(0);

    const c = await confirmedBooking(19);
    const left = await payBooking(db, tenantId, actor, { reservationId: c.id, method: 'card', amount: 5_000, source: 'tok_3ds', idempotencyKey: key() });
    await cancelReservation(db, tenantId, actor, c.id, 'Customer changed plans');
    const after = (await bookingMoney(db, tenantId, c.id)).payments.find((p) => p.id === left.payment.id)!;
    expect(after.status).toBe('failed');
  });
});

describe('customer link lifetime (QA JG-08)', () => {
  it('a live booking keeps its link; a cancelled, settled booking long past its return date does not', async () => {
    const b = await confirmedBooking(14);
    expect(await bookingLinkExpired(db, tenantId, b.id)).toBe(false);
    expect(await bookingLinkExpired(db, tenantId, b.id, new Date(Date.UTC(2031, 0, 1)))).toBe(false); // still confirmed
    await cancelReservation(db, tenantId, actor, b.id, 'Customer changed plans');
    expect(await bookingLinkExpired(db, tenantId, b.id)).toBe(false); // return date not 60 days past yet
    expect(await bookingLinkExpired(db, tenantId, b.id, new Date(Date.UTC(2031, 0, 1)))).toBe(true);
  });
});

describe('webhooks (exit: a replayed webhook changes nothing)', () => {
  it('3-D Secure completes by webhook once; replays and repeats change nothing', async () => {
    const b = await confirmedBooking(22);
    const p = await payBooking(db, tenantId, actor, { reservationId: b.id, method: 'card', amount: 20_000, source: 'tok_3ds', idempotencyKey: key() });
    expect(p.payment.status).toBe('requires_action');
    expect(p.actionUrl).toContain('/test-gateway/3ds/');
    const body = JSON.stringify({ id: `evt_${run}_1`, type: 'payment.succeeded', gatewayRef: p.payment.gatewayRef, amount: 20_000, currency: 'AED', occurredAt: new Date().toISOString() });

    const first = await handleWebhook(db, 'test', body, { 'x-rh-signature': signWebhook(body, SECRET) }, SECRET);
    expect(first).toEqual({ duplicate: false, result: 'now succeeded' });
    const after = await ledgerSums(b.id);

    const replay = await handleWebhook(db, 'test', body, { 'x-rh-signature': signWebhook(body, SECRET) }, SECRET);
    expect(replay.duplicate).toBe(true);
    // Same result under a new event id: still no second posting.
    const body2 = body.replace(`evt_${run}_1`, `evt_${run}_2`);
    const repeat = await handleWebhook(db, 'test', body2, { 'x-rh-signature': signWebhook(body2, SECRET) }, SECRET);
    expect(repeat.result).toMatch(/no change/);
    expect(await ledgerSums(b.id)).toEqual(after);
    const m = await bookingMoney(db, tenantId, b.id);
    expect(m.paid).toBe(20_000);
    expect(m.documents.filter((d) => d.kind === 'receipt')).toHaveLength(1);
    expect(m.reconciled).toBe(true);
  });

  it('an event stored but never processed (a crash mid-way) is processed by the retry, once (QA JG-03)', async () => {
    const b = await confirmedBooking(26);
    const p = await payBooking(db, tenantId, actor, { reservationId: b.id, method: 'card', amount: 15_000, source: 'tok_3ds', idempotencyKey: key() });
    expect(p.payment.status).toBe('requires_action');
    const evt = `evt_${run}_crash`;
    const body = JSON.stringify({ id: evt, type: 'payment.succeeded', gatewayRef: p.payment.gatewayRef, amount: 15_000, currency: 'AED', occurredAt: new Date().toISOString() });
    // The first delivery stored the event, then the process died before applying it.
    await recordWebhook(db, 'test', evt, JSON.parse(body));
    await owner.db.execute(sql`update webhook_events set claimed_at = now() - interval '5 minutes' where event_id = ${evt}`);
    const retry = await handleWebhook(db, 'test', body, { 'x-rh-signature': signWebhook(body, SECRET) }, SECRET);
    expect(retry).toEqual({ duplicate: false, result: 'now succeeded' });
    const again = await handleWebhook(db, 'test', body, { 'x-rh-signature': signWebhook(body, SECRET) }, SECRET);
    expect(again.duplicate).toBe(true);
    const m = await bookingMoney(db, tenantId, b.id);
    expect(m.paid).toBe(15_000);
    expect(m.reconciled).toBe(true);
  });

  it('refuses a bad signature and a stale one (replay window)', async () => {
    const body = JSON.stringify({ id: `evt_${run}_bad`, type: 'payment.succeeded', gatewayRef: 'tg_x', amount: 1, currency: 'AED', occurredAt: new Date().toISOString() });
    await expect(handleWebhook(db, 'test', body, { 'x-rh-signature': signWebhook(body, 'wrong') }, SECRET)).rejects.toThrow(/Bad signature/);
    const old = signWebhook(body, SECRET, new Date(Date.now() - 3_600_000));
    await expect(handleWebhook(db, 'test', body, { 'x-rh-signature': old }, SECRET)).rejects.toThrow(/too old/);
  });

  it('a refund made in the gateway dashboard is recorded once', async () => {
    const b = await confirmedBooking(26);
    const p = await payBooking(db, tenantId, actor, { reservationId: b.id, method: 'card', amount: 20_000, source: 'tok_visa', idempotencyKey: key() });
    const body = JSON.stringify({ id: `evt_${run}_rf`, type: 'payment.refunded', gatewayRef: p.payment.gatewayRef, amount: 5_000, currency: 'AED', occurredAt: new Date().toISOString() });
    expect((await handleWebhook(db, 'test', body, { 'x-rh-signature': signWebhook(body, SECRET) }, SECRET)).result).toBe('refund of 5000 recorded');
    const body2 = body.replace('_rf"', '_rf2"');
    expect((await handleWebhook(db, 'test', body2, { 'x-rh-signature': signWebhook(body2, SECRET) }, SECRET)).result).toMatch(/already recorded/);
    const m = await bookingMoney(db, tenantId, b.id);
    expect(m.refunded).toBe(5_000);
    expect(m.reconciled).toBe(true);
  });
});

describe('immutability (exit: an issued invoice cannot change)', () => {
  it('the app cannot update or delete issued documents or ledger lines; even the owner role cannot edit a document', async () => {
    const b = await confirmedBooking(3);
    const inv = await issueBookingInvoice(db, tenantId, actor, b.id);
    const err = (p: Promise<unknown>) => p.then(() => null, (e: { cause?: { message?: string }; message?: string }) => e.cause?.message ?? e.message ?? '');
    expect(await err(withTenant(db, tenantId, (tx) => tx.execute(sql`update issued_documents set gross = 1 where id = ${inv.id}::uuid`)))).toMatch(/permission denied/);
    expect(await err(withTenant(db, tenantId, (tx) => tx.execute(sql`delete from issued_documents where id = ${inv.id}::uuid`)))).toMatch(/permission denied/);
    expect(await err(withTenant(db, tenantId, (tx) => tx.execute(sql`update ledger_entries set debit = debit + 1 where order_id = ${b.id}::uuid`)))).toMatch(/permission denied/);
    expect(await err(owner.db.execute(sql`update issued_documents set gross = 1, net = 1, tax = 0 where id = ${inv.id}::uuid`))).toMatch(/cannot be changed/);
    expect(await err(owner.db.execute(sql`delete from issued_documents where id = ${inv.id}::uuid`))).toMatch(/cannot be changed/);
  });

  it('the database refuses an unbalanced ledger entry at commit', async () => {
    const b = await confirmedBooking(6);
    const msg = await withTenant(db, tenantId, (tx) =>
      tx.execute(sql`insert into ledger_entries (tenant_id, entry_group, order_id, account, debit, currency, memo, source_type) values (${tenantId}::uuid, gen_random_uuid(), ${b.id}::uuid, 'cash:till', 100, 'AED', 'one-sided', 'test')`), CARS,
    ).then(() => '', (e: { cause?: { message?: string }; message?: string }) => e.cause?.message ?? e.message ?? '');
    expect(msg).toMatch(/does not balance/);
  });
});
