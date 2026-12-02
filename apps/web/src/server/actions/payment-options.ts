'use server';

import { revalidatePath } from 'next/cache';
import { PAYMENT_PRESETS, paymentExtrasSchema, paymentOptionSchema, type PaymentPresetKey } from '@rental/core';
import { applyPaymentPreset, deletePaymentOption, reorderPaymentOptions, savePaymentOption, updatePreferences } from '@rental/db';
import { invalid, type ActionResult } from '@/lib/result';
import { requireSettingsAccess } from '../context';
import { db } from '../db';
import { run } from './run';

const refresh = (slug: string) => revalidatePath(`/${slug}/settings/payments`);

/** "How do you want to get paid?": add the methods a ready-made answer needs. Existing ones are left alone. */
export async function applyPaymentPresetAction(slug: string, key: string): Promise<ActionResult> {
  return run(async () => {
    const ctx = await requireSettingsAccess(slug);
    if (!PAYMENT_PRESETS.some((p) => p.key === key)) return { ok: false, error: 'Choose one of the options on the page.' };
    const r = await applyPaymentPreset(db, ctx.tenant.id, ctx.actor, key as PaymentPresetKey);
    refresh(slug);
    const needs = PAYMENT_PRESETS.find((p) => p.key === key)!.methods.filter((m) => r.added.includes(m) && ['zelle', 'venmo'].includes(m));
    return {
      ok: true,
      message: r.added.length
        ? needs.length ? 'Added. Fill in your payment details below, then switch them on.' : 'Added. Customers can now choose these at checkout.'
        : 'Those are already set up.',
    };
  });
}

export async function savePaymentOptionAction(slug: string, input: unknown): Promise<ActionResult<{ id: string }>> {
  return run<{ id: string }>(async () => {
    const ctx = await requireSettingsAccess(slug);
    const parsed = paymentOptionSchema.safeParse(input);
    if (!parsed.success) return invalid(parsed.error);
    const row = await savePaymentOption(db, ctx.tenant.id, ctx.actor, parsed.data);
    refresh(slug);
    return { ok: true, data: { id: row.id }, message: row.enabled ? `${row.label} is on.` : `${row.label} saved, and switched off.` };
  });
}

export async function deletePaymentOptionAction(slug: string, id: string): Promise<ActionResult> {
  return run(async () => {
    const ctx = await requireSettingsAccess(slug);
    await deletePaymentOption(db, ctx.tenant.id, ctx.actor, id);
    refresh(slug);
    return { ok: true, message: 'Removed.' };
  });
}

export async function reorderPaymentOptionsAction(slug: string, ids: string[]): Promise<ActionResult> {
  return run(async () => {
    const ctx = await requireSettingsAccess(slug);
    if (!Array.isArray(ids) || ids.length > 30 || ids.some((i) => typeof i !== 'string')) return { ok: false, error: 'Could not reorder.' };
    await reorderPaymentOptions(db, ctx.tenant.id, ids);
    refresh(slug);
    return { ok: true };
  });
}

/** Card extras: Apple Pay and Google Pay, bank debit, pay later, Cash App Pay and the card fee. */
export async function savePaymentExtrasAction(slug: string, input: unknown): Promise<ActionResult> {
  return run(async () => {
    const ctx = await requireSettingsAccess(slug);
    const parsed = paymentExtrasSchema.safeParse(input);
    if (!parsed.success) return invalid(parsed.error);
    await updatePreferences(db, ctx.tenant.id, ctx.actor, 'payments', parsed.data);
    refresh(slug);
    return { ok: true, message: 'Saved. Customers see the change on their next payment.' };
  });
}
