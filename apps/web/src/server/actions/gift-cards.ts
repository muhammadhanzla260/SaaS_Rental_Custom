'use server';

import { revalidatePath } from 'next/cache';
import { after } from 'next/server';
import { z } from 'zod';
import { formatMoney, giftCardSchema } from '@rental/core';
import { giftCardBalance, issueGiftCard, redeemGiftCard, voidGiftCard } from '@rental/db';
import { dispatchOrder } from '@rental/messaging';
import { invalid, type ActionResult } from '@rental/kernel';
import { requirePermission } from '../context';
import { db } from '../db';
import { run } from './run';

const uuid = z.uuid();

/** Sell or give a gift card: the code is made here and shown once, ready to hand over or email. */
export async function issueGiftCardAction(slug: string, input: unknown): Promise<ActionResult<{ code: string }>> {
  return run<{ code: string }>(async () => {
    const ctx = await requirePermission(slug, 'payments.record');
    const parsed = giftCardSchema.safeParse(input);
    if (!parsed.success) return invalid(parsed.error);
    // QA JG-05: a free card is money given away, so only roles that may refund and give credit can issue one.
    if (parsed.data.paidBy === 'free' && !ctx.can('payments.refund')) return { ok: false, error: 'Your role can sell gift cards but not give them away free. Ask a manager.' };
    const card = await issueGiftCard(db, ctx.tenant.id, ctx.actor, parsed.data);
    revalidatePath(`/${slug}/gift-cards`);
    return { ok: true, data: { code: card.code }, message: `Gift card ${card.code} for ${formatMoney(card.initialCents, ctx.tenant.currency)} is ready.` };
  });
}

export async function voidGiftCardAction(slug: string, id: string): Promise<ActionResult> {
  return run(async () => {
    const ctx = await requirePermission(slug, 'payments.refund');
    const row = await voidGiftCard(db, ctx.tenant.id, ctx.actor, uuid.parse(id));
    revalidatePath(`/${slug}/gift-cards`);
    return row ? { ok: true, message: `${row.code} is cancelled. Its balance can no longer be used.` } : { ok: false, error: 'That card is already cancelled.' };
  });
}

export async function checkGiftCardAction(slug: string, code: string): Promise<ActionResult<{ code: string; balance: string; problem: string | null }>> {
  return run<{ code: string; balance: string; problem: string | null }>(async () => {
    const ctx = await requirePermission(slug, 'orders.view');
    const r = await giftCardBalance(db, ctx.tenant.id, String(code ?? ''));
    if (!r) return { ok: false, error: 'No gift card with that code.' };
    return { ok: true, data: { code: r.code, balance: formatMoney(r.balanceCents, ctx.tenant.currency), problem: r.problem } };
  });
}

/** Staff use a gift card on an order (it pays as much as the order still owes). */
export async function redeemGiftCardAction(slug: string, orderId: string, code: string): Promise<ActionResult> {
  return run(async () => {
    const ctx = await requirePermission(slug, 'payments.record');
    const r = await redeemGiftCard(db, ctx.tenant.id, ctx.actor, uuid.parse(orderId), ctx.prefs, { code: String(code ?? '') });
    after(() => dispatchOrder(db, ctx.tenant.id, r.order.id).catch((e) => console.error('[dispatch]', e)));
    revalidatePath(`/${slug}/orders/${orderId}`);
    return { ok: true, message: `Gift card paid ${formatMoney(r.usedCents, ctx.tenant.currency)}. ${r.balanceCents > 0 ? `${formatMoney(r.balanceCents, ctx.tenant.currency)} is left on the card.` : 'The card is now used up.'}${r.depositCovered ? ' The deposit is covered: press Book to confirm the booking.' : ''}` };
  });
}
