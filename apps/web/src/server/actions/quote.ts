'use server';

/**
 * The customer's quote page (public). Every action starts from the link's token:
 * it names exactly one order, and everything else is read inside that order's
 * workspace with row-level security on. Customer edits go through the same
 * services as staff edits (pricing, versions, messages).
 */
import { headers } from 'next/headers';
import { after } from 'next/server';
import { z } from 'zod';
import { parsePreferences, signSchema, utcToWallTime } from '@rental/core';
import { alertPayment, enqueueOfficeAlert, getOrder, orderInputFrom, promisePayment, quoteContext, redeemGiftCard, resolveOrderToken, signAgreement, transitionOrder, updateOrder, withTenant } from '@rental/db';
import { THROTTLE, throttleHit } from '@rental/platform';
import { dispatchMessage, dispatchOrder } from '@rental/messaging';
import { amountDue, finishCardPayment, startCardPayment, stillAvailable } from '@rental/payments';
import { invalid, type ActionResult } from '@rental/kernel';
import { clientKey } from '../context';
import { db } from '../db';
import { run } from './run';

async function load(token: string) {
  const ref = await resolveOrderToken(db, token);
  if (!ref) throw Object.assign(new Error('This link is not valid any more.'), { expected: true });
  const q = await quoteContext(db, ref.tenantId, ref.orderId);
  if (!q) throw Object.assign(new Error('This link is not valid any more.'), { expected: true });
  if (q.order.status === 'cancelled') throw Object.assign(new Error('This order was cancelled.'), { expected: true });
  return q;
}
const open = (q: Awaited<ReturnType<typeof load>>) => q.order.status === 'draft' || q.order.status === 'quote_sent';
// The location's date, as the page shows it (in UTC the quote would expire hours early every US evening).
const expired = (q: Awaited<ReturnType<typeof load>>) => open(q) && !!q.order.quoteExpiresOn && q.order.quoteExpiresOn < utcToWallTime(new Date(), q.location.timezone).date;

/** Expected problems become a friendly message; anything else is logged and hidden. */
async function safe<T>(fn: () => Promise<ActionResult<T>>): Promise<ActionResult<T>> {
  try {
    return await run<T>(fn);
  } catch (e) {
    if ((e as { expected?: boolean }).expected) return { ok: false, error: (e as Error).message };
    throw e;
  }
}

export async function quoteRequestChangesAction(token: string, message: string): Promise<ActionResult> {
  return safe(async () => {
    const q = await load(token);
    const text = z.string().trim().min(3, 'Tell us what you would like to change.').max(2000).safeParse(message);
    if (!text.success) return { ok: false, error: text.error.issues[0]!.message };
    const row = await withTenant(db, q.tenant.id, (tx) =>
      // One request per order every 10 minutes: the link needs no sign-in, so it must not become an email cannon.
      enqueueOfficeAlert(tx, q.tenant.id, 'change_request', `${q.order.id}:change_request:${Math.floor(Date.now() / 600_000)}`, q.order.id, { reason: text.data }),
    );
    if (row) after(() => dispatchMessage(db, q.tenant.id, row.id).then(() => undefined).catch((e) => console.error('[dispatch]', e)));
    return { ok: true, message: `Thanks! ${q.tenant.name} will get back to you.` };
  });
}

export async function quoteSignAction(token: string, input: unknown): Promise<ActionResult<{ signedAt: string }>> {
  return safe<{ signedAt: string }>(async () => {
    const q = await load(token);
    if (expired(q)) return { ok: false, error: 'This quote has expired. Ask for a new one.' };
    const parsed = signSchema.safeParse(input);
    if (!parsed.success) return invalid(parsed.error);
    const h = await headers();
    const ip = h.get('x-forwarded-for')?.split(',')[0]?.trim() || h.get('x-real-ip') || null;
    // The waiver is what the salesperson quoted: the signature records it, the customer does not choose it.
    const s = await signAgreement(db, q.tenant.id, q.order.id, { ...parsed.data, waiverAccepted: q.order.damageWaiver }, { ip, userAgent: h.get('user-agent') });
    return { ok: true, data: { signedAt: s.signedAt.toISOString() } };
  });
}

export type StartPayment = { clientSecret: string; intentId: string; publishableKey: string; amountCents: number; feeCents: number };

export async function quoteStartPaymentAction(token: string, saveCard: boolean, payFull = false): Promise<ActionResult<StartPayment>> {
  return safe<StartPayment>(async () => {
    const q = await load(token);
    if (expired(q)) return { ok: false, error: 'This quote has expired. Ask for a new one.' };
    if (open(q) && !q.signature) return { ok: false, error: 'Please sign the agreement first.' };
    const r = await startCardPayment(db, q, { saveCard, payFull: payFull === true });
    return { ok: true, data: { clientSecret: r.clientSecret, intentId: r.intentId, publishableKey: r.publishableKey, amountCents: r.amountCents, feeCents: r.feeCents } };
  });
}

export async function quoteFinishPaymentAction(token: string, intentId: string): Promise<ActionResult<{ paymentNumber: string; last4: string | null; brand: string | null }>> {
  return safe<{ paymentNumber: string; last4: string | null; brand: string | null }>(async () => {
    const q = await load(token);
    const r = await finishCardPayment(db, q, z.string().regex(/^pi_[A-Za-z0-9]+$/).parse(intentId));
    if (!r.ok) return { ok: false, error: r.error };
    // Receipt and booking confirmation go out right after the response.
    after(() => dispatchOrder(db, q.tenant.id, q.order.id).catch((e) => console.error('[dispatch]', e)));
    return { ok: true, data: { paymentNumber: r.paymentNumber, last4: r.last4, brand: r.brand } };
  });
}

/** No deposit asked: signing books the order. */
export async function quoteBookAction(token: string): Promise<ActionResult> {
  return safe(async () => {
    const q = await load(token);
    if (!open(q)) return { ok: true };
    if (q.order.depositDueCents > 0) return { ok: false, error: 'A deposit is needed to book.' };
    if (!q.signature) return { ok: false, error: 'Please sign the agreement first.' };
    await transitionOrder(db, q.tenant.id, { type: 'customer' }, q.order.id, 'book', parsePreferences(q.tenant.settings));
    after(() => dispatchOrder(db, q.tenant.id, q.order.id).catch((e) => console.error('[dispatch]', e)));
    return { ok: true, message: 'Booked!' };
  });
}

/**
 * The customer picks a manual way to pay (Zelle, cash, pay the driver...). Nothing is booked or marked paid:
 * the office is told and records the money when it arrives. Choosing again replaces the earlier choice.
 */
export async function quotePromisePaymentAction(token: string, optionId: string, plan: string): Promise<ActionResult> {
  return safe(async () => {
    const q = await load(token);
    if (expired(q)) return { ok: false, error: 'This quote has expired. Ask for a new one.' };
    if (open(q) && !q.signature) return { ok: false, error: 'Please sign the agreement first.' };
    // QA JG-08: the link needs no sign-in, so choices are rate-limited per address.
    const wait = await throttleHit(db, `promise:${q.tenant.id}:${await clientKey()}`, THROTTLE.onlineBooking);
    if (wait) return { ok: false, error: `Too many tries. Try again in ${Math.ceil(wait / 60)} minutes, or call ${q.tenant.name}.` };
    const id = z.uuid().safeParse(optionId);
    const p = z.enum(['deposit', 'full']).safeParse(plan);
    if (!id.success || !p.success) return { ok: false, error: 'Choose how you would like to pay.' };
    const left = Math.max(0, q.order.totalCents - q.order.paidCents);
    const stage = open(q) ? p.data : 'balance';
    const cents = stage === 'full' ? left : amountDue(q).amountCents;
    if (cents <= 0) return { ok: false, error: 'There is nothing to pay right now.' };
    await promisePayment(db, q.tenant.id, { type: 'customer' }, q.order.id, { methodId: id.data, plan: stage, amountCents: cents });
    after(() => dispatchOrder(db, q.tenant.id, q.order.id).catch((e) => console.error('[dispatch]', e)));
    return { ok: true, message: `Thanks! ${q.tenant.name} will confirm when your payment arrives.` };
  });
}

/**
 * The customer uses a gift card on the quote page. It pays as much as the order owes; once the deposit is covered
 * on a signed quote, the order is booked. Ten tries per address per hour, so codes cannot be guessed.
 */
export async function quoteRedeemGiftCardAction(token: string, code: string): Promise<ActionResult> {
  return safe(async () => {
    const q = await load(token);
    if (expired(q)) return { ok: false, error: 'This quote has expired. Ask for a new one.' };
    if (open(q) && !q.signature) return { ok: false, error: 'Please sign the agreement first.' };
    const wait = await throttleHit(db, `giftcard:${q.tenant.id}:${await clientKey()}`, THROTTLE.onlineBooking);
    if (wait) return { ok: false, error: `Too many tries. Try again in ${Math.ceil(wait / 60)} minutes, or call ${q.tenant.name}.` };
    const prefs = parsePreferences(q.tenant.settings);
    // QA JG-04: never spend a card on a quote that can no longer be booked.
    if (open(q)) {
      const avail = await stillAvailable(db, q);
      if (!avail.ok) return { ok: false, error: `Sorry, ${avail.short.join(', ')} ${avail.short.length === 1 ? 'is' : 'are'} no longer available for this time. Your gift card was not used. Please contact ${q.tenant.name}.` };
    }
    const r = await redeemGiftCard(db, q.tenant.id, { type: 'customer' }, q.order.id, prefs, { code: String(code ?? '') });
    if (open(q) && r.order.paidCents >= q.order.depositDueCents) {
      try {
        await transitionOrder(db, q.tenant.id, { type: 'customer' }, q.order.id, 'book', prefs);
      } catch (e) {
        // The payment stands; a person decides (book it, or refund it back onto the card).
        await alertPayment(db, q.tenant.id, q.order.id, `giftcard-book:${r.payment.id}`,
          `A gift card paid ${(r.usedCents / 100).toFixed(2)} on ${q.order.number}, but the order could not be booked automatically (${(e as Error).message}). Book it, or cancel and refund it back onto the card.`);
        return { ok: true, message: `Your gift card paid ${(r.usedCents / 100).toFixed(2)}. ${q.tenant.name} will confirm your booking shortly.` };
      }
    }
    after(() => dispatchOrder(db, q.tenant.id, q.order.id).catch((e) => console.error('[dispatch]', e)));
    const money = (c: number) => `$${(c / 100).toFixed(2)}`;
    return { ok: true, message: `Your gift card paid ${money(r.usedCents)}.${r.balanceCents > 0 ? ` ${money(r.balanceCents)} is left on it for next time.` : ''}` };
  });
}
