'use server';

/**
 * Booking money (C3): take payments and deposits, finish test 3-D Secure, refund, release or keep a
 * deposit, issue documents. Refunds, deposit releases, captures and credit notes move money out or
 * change what the customer owes, so they need a fresh step-up (the person re-enters their password).
 */
import { revalidatePath } from 'next/cache';
import { STEP_UP_MAX_AGE_SECONDS } from '@rental/core';
import { bookingMoney, creditBookingInvoice, issueBookingInvoice, keepFromDeposit, payBooking, payFromDeposit, refundBookingPayment, releaseDeposit, secureDeposit } from '@rental/cars/server';
import { credentialPasswordHash, markStepUp, stepUpAgeSeconds } from '@rental/platform';
import { parseMajor } from '@rental/kernel';
import { abandonPayment, finishTestThreeDs } from '@rental/payments';
import type { ActionResult } from '@/lib/result';
import { auth } from '../auth';
import { requirePermission } from '../context';
import { db } from '../db';
import { run } from './run';

const CARS = { verticals: 'cars' as const };
const UUID = /^[0-9a-f-]{36}$/i;

/** Asks the screen to show the step-up prompt, then retry. */
const STEP_UP = { ok: false as const, error: 'Confirm it is you: enter your password to continue.', fieldErrors: { stepUp: 'required' } };

async function steppedUp(sessionToken: string) {
  const age = await stepUpAgeSeconds(db, sessionToken);
  return age !== null && age <= STEP_UP_MAX_AGE_SECONDS;
}

function amountOf(text: string, currency: string): number {
  const t = String(text ?? '').trim().replace(/,/g, '');
  if (!/^\d+(\.\d+)?$/.test(t)) throw new Error('amount');
  return parseMajor(t, currency).amount;
}

const page = (slug: string, id: string) => revalidatePath(`/${slug}/reservations/${id}`);

/** Re-enter the password: sensitive money actions work for the next 10 minutes. */
export async function stepUpAction(slug: string, password: string): Promise<ActionResult> {
  return run(async () => {
    const ctx = await requirePermission(slug, 'orders.view');
    const hash = await credentialPasswordHash(db, ctx.user.id);
    if (!hash) return { ok: false, error: 'Your account signs in by email link, so it has no password. Set one in Account › Security first.' };
    const ok = await (await auth.$context).password.verify({ hash, password });
    if (!ok) return { ok: false, error: 'That password is not right.', fieldErrors: { password: 'That password is not right.' } };
    await markStepUp(db, ctx.sessionToken);
    return { ok: true, message: 'Confirmed' };
  });
}

export async function payBookingAction(slug: string, raw: { reservationId: string; method: 'card' | 'cash' | 'bank_transfer'; amount: string; token?: string; key: string }): Promise<ActionResult<{ status: string; paymentId: string; actionUrl: string | null; receipt: string | null }>> {
  return run(async () => {
    const ctx = await requirePermission(slug, 'payments.record');
    if (!UUID.test(raw.reservationId) || !UUID.test(raw.key)) return { ok: false, error: 'Refresh the page and try again.' };
    let amount: number;
    try {
      amount = amountOf(raw.amount, ctx.tenant.currency);
    } catch {
      return { ok: false, error: 'Enter an amount like 450 or 450.50.', fieldErrors: { amount: 'Enter an amount like 450 or 450.50.' } };
    }
    const r = await payBooking(db, ctx.tenant.id, ctx.actor, { reservationId: raw.reservationId, method: raw.method, amount, source: raw.method === 'card' ? raw.token : undefined, idempotencyKey: raw.key });
    page(slug, raw.reservationId);
    if (r.payment.status === 'failed') return { ok: false, error: r.payment.failureReason ?? 'The card was declined.' };
    return { ok: true, data: { status: r.payment.status, paymentId: r.payment.id, actionUrl: r.actionUrl, receipt: r.payment.receiptNumber } };
  });
}

export async function secureDepositAction(slug: string, raw: { reservationId: string; method: 'card' | 'cash'; token?: string; key: string }): Promise<ActionResult<{ status: string; kind: string; paymentId: string; actionUrl: string | null }>> {
  return run(async () => {
    const ctx = await requirePermission(slug, 'payments.record');
    if (!UUID.test(raw.reservationId) || !UUID.test(raw.key)) return { ok: false, error: 'Refresh the page and try again.' };
    const r = await secureDeposit(db, ctx.tenant.id, ctx.actor, { reservationId: raw.reservationId, method: raw.method, source: raw.method === 'card' ? raw.token : undefined, idempotencyKey: raw.key });
    page(slug, raw.reservationId);
    if (r.payment.status === 'failed') return { ok: false, error: r.payment.failureReason ?? 'The card was declined.' };
    return { ok: true, data: { status: r.payment.status, kind: r.payment.kind, paymentId: r.payment.id, actionUrl: r.actionUrl } };
  });
}

/** Test mode only: the 3-D Secure page answers pass or fail. */
export async function finishTestThreeDsAction(slug: string, reservationId: string, paymentId: string, pass: boolean): Promise<ActionResult<{ status: string }>> {
  return run(async () => {
    const ctx = await requirePermission(slug, 'payments.record');
    const p = await finishTestThreeDs(db, ctx.tenant.id, ctx.actor, paymentId, pass, CARS);
    page(slug, reservationId);
    return p.status === 'failed' ? { ok: false, error: '3-D Secure failed; nothing was charged.' } : { ok: true, data: { status: p.status } };
  });
}

/** Cancel a card attempt left waiting for the bank check (page reloaded, customer walked away): QA AM-10. */
export async function abandonPaymentAction(slug: string, reservationId: string, paymentId: string): Promise<ActionResult> {
  return run(async () => {
    const ctx = await requirePermission(slug, 'payments.record');
    await abandonPayment(db, ctx.tenant.id, ctx.actor, paymentId, 'Cancelled at the counter before the bank check finished', CARS);
    page(slug, reservationId);
    return { ok: true, message: 'Attempt cancelled. Nothing was charged.' };
  });
}

export async function refundPaymentAction(slug: string, raw: { reservationId: string; paymentId: string; amount: string; reason: string; key: string }): Promise<ActionResult> {
  return run(async (): Promise<ActionResult> => {
    const ctx = await requirePermission(slug, 'payments.refund');
    // Check what was typed first, then ask for the password (QA AM-12).
    let amount: number;
    try {
      amount = amountOf(raw.amount, ctx.tenant.currency);
    } catch {
      return { ok: false, error: 'Enter an amount like 100 or 100.50.', fieldErrors: { amount: 'Enter an amount like 100 or 100.50.' } };
    }
    if (!raw.reason?.trim()) return { ok: false, error: 'Say why you are refunding.', fieldErrors: { reason: 'Say why you are refunding.' } };
    const pay = (await bookingMoney(db, ctx.tenant.id, raw.reservationId)).payments.find((x) => x.id === raw.paymentId);
    if (!pay) return { ok: false, error: 'Payment not found.' };
    const left = pay.captured - pay.refunded - pay.applied;
    if (amount <= 0 || amount > left) return { ok: false, error: 'The refund is more than what is left on this payment.', fieldErrors: { amount: 'More than is left on this payment.' } };
    if (!(await steppedUp(ctx.sessionToken))) return STEP_UP;
    await refundBookingPayment(db, ctx.tenant.id, ctx.actor, { paymentId: raw.paymentId, amount, reason: raw.reason, idempotencyKey: raw.key }, CARS);
    page(slug, raw.reservationId);
    return { ok: true, message: 'Refunded' };
  });
}

export async function releaseDepositAction(slug: string, reservationId: string, paymentId: string, key: string): Promise<ActionResult> {
  return run(async () => {
    const ctx = await requirePermission(slug, 'payments.refund');
    if (!(await steppedUp(ctx.sessionToken))) return STEP_UP;
    await releaseDeposit(db, ctx.tenant.id, ctx.actor, paymentId, key);
    page(slug, reservationId);
    return { ok: true, message: 'Deposit released' };
  });
}

/** Pay what is owed (return charges) from the security deposit: moves deposit money, so it needs a step-up. */
export async function payFromDepositAction(slug: string, reservationId: string): Promise<ActionResult> {
  return run(async () => {
    const ctx = await requirePermission(slug, 'payments.refund');
    if (!(await steppedUp(ctx.sessionToken))) return STEP_UP;
    const r = await payFromDeposit(db, ctx.tenant.id, ctx.actor, reservationId);
    page(slug, reservationId);
    return { ok: true, message: r.stillOwed > 0 ? `Paid from the deposit; ${r.stillOwed} still owed` : `Paid from the deposit · receipt ${r.applied.map((a) => a.receipt).join(', ')}` };
  });
}

export async function keepDepositAction(slug: string, raw: { reservationId: string; paymentId: string; amount: string }): Promise<ActionResult> {
  return run(async () => {
    const ctx = await requirePermission(slug, 'payments.refund');
    if (!(await steppedUp(ctx.sessionToken))) return STEP_UP;
    let amount: number;
    try {
      amount = amountOf(raw.amount, ctx.tenant.currency);
    } catch {
      return { ok: false, error: 'Enter an amount.', fieldErrors: { amount: 'Enter an amount.' } };
    }
    await keepFromDeposit(db, ctx.tenant.id, ctx.actor, raw.paymentId, amount);
    page(slug, raw.reservationId);
    return { ok: true, message: 'Kept from the deposit' };
  });
}

export async function issueInvoiceAction(slug: string, reservationId: string): Promise<ActionResult<{ number: string }>> {
  return run(async () => {
    const ctx = await requirePermission(slug, 'payments.record');
    const d = await issueBookingInvoice(db, ctx.tenant.id, ctx.actor, reservationId);
    page(slug, reservationId);
    return { ok: true, data: { number: d.number } };
  });
}

export async function creditInvoiceAction(slug: string, reservationId: string, reason: string): Promise<ActionResult<{ number: string | null }>> {
  return run(async () => {
    const ctx = await requirePermission(slug, 'payments.refund');
    if (!(await steppedUp(ctx.sessionToken))) return STEP_UP;
    if (!reason.trim()) return { ok: false, error: 'Say why you are crediting the invoice.', fieldErrors: { reason: 'Required' } };
    const d = await creditBookingInvoice(db, ctx.tenant.id, ctx.actor, reservationId, reason.trim().slice(0, 200));
    page(slug, reservationId);
    return { ok: true, data: { number: d?.number ?? null }, message: d ? `Credit note ${d.number}` : 'Nothing left to credit' };
  });
}
