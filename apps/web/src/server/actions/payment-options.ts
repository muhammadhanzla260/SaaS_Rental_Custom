'use server';

import { revalidatePath } from 'next/cache';
import { PAYMENT_PRESETS, paymentExtrasSchema, paymentOptionSchema, type PaymentPresetKey } from '@rental/core';
import { applyPaymentPreset, deletePaymentOption, disconnectStripeAccount, getIntegrations, reorderPaymentOptions, savePaymentOption, updatePreferences } from '@rental/db';
import { connectAuthorizeUrl, connectConfigured, revokeConnect, signConnectState } from '@rental/payments';
import { invalid, type ActionResult } from '@rental/kernel';
import { requireSettingsAccess } from '../context';
import { db } from '../db';
import { removeStripe } from '../stripe-check';
import { run } from './run';

const refresh = (slug: string) => revalidatePath(`/${slug}/settings/payments`);

/** "How do you want to get paid?": add the methods a ready-made answer needs. Existing ones are left alone. */
export async function applyPaymentPresetAction(slug: string, key: string): Promise<ActionResult> {
  return run(async () => {
    const ctx = await requireSettingsAccess(slug);
    if (!PAYMENT_PRESETS.some((p) => p.key === key)) return { ok: false, error: 'Choose one of the options on the page.' };
    if (key === 'cards') {
      const card = (await getIntegrations(db, ctx.tenant.id)).orgPayments;
      const on = card?.provider === 'stripe' && (card.hasSecret || card.connectionMode === 'connect');
      return on ? { ok: true, message: 'Cards are already connected. Customers can pay by card on the quote page.' } : { ok: false, error: 'Cards need a card provider. Use "Connect cards" just below to link Stripe.' };
    }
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

/** "Connect with Stripe": a signed, 10-minute link to Stripe's own sign-in and approve page. */
export async function startStripeConnectAction(slug: string): Promise<ActionResult<{ url: string }>> {
  return run<{ url: string }>(async () => {
    const ctx = await requireSettingsAccess(slug);
    if (!connectConfigured()) return { ok: false, error: 'Card payments are not switched on for Rent Hatch yet. Contact Rent Hatch support.' };
    const base = process.env.APP_URL || process.env.BETTER_AUTH_URL || '';
    const state = signConnectState({ tenantId: ctx.tenant.id, slug, userId: ctx.user.id });
    return { ok: true, data: { url: connectAuthorizeUrl(state, `${base}/api/stripe/connect/callback`, ctx.tenant.email ?? ctx.user.email) } };
  });
}

/** Remove Stripe that runs on the owner's own keys: Rent Hatch's webhook leaves their account and the keys are forgotten. */
export async function removeStripeKeysAction(slug: string, locationId?: string | null): Promise<ActionResult> {
  return run(async () => {
    const ctx = await requireSettingsAccess(slug);
    const acc = (await getIntegrations(db, ctx.tenant.id)).payments.find((a) => (a.locationId ?? null) === (locationId ?? null));
    if (!acc || acc.provider !== 'stripe' || acc.connectionMode === 'connect') return { ok: false, error: 'Stripe is not set up here.' };
    await removeStripe(ctx.tenant.id, ctx.actor, acc);
    refresh(slug);
    return { ok: true, message: 'Stripe is removed. Customers can still pay the other ways you offer.' };
  });
}

/** Stop using the connected Stripe account (Stripe also removes Rent Hatch's access to it). */
export async function disconnectStripeAction(slug: string): Promise<ActionResult> {
  return run(async () => {
    const ctx = await requireSettingsAccess(slug);
    const acc = (await getIntegrations(db, ctx.tenant.id)).orgPayments;
    if (!acc || acc.connectionMode !== 'connect' || !acc.stripeAccountId) return { ok: false, error: 'No Stripe account is connected.' };
    // Unlink here even if Stripe is unreachable; Stripe's own record is cleaned up when it answers.
    await revokeConnect(acc.stripeAccountId).catch((e) => console.error('[stripe deauthorize]', (e as Error).message));
    await disconnectStripeAccount(db, ctx.tenant.id, ctx.actor, acc.id, 'owner');
    refresh(slug);
    return { ok: true, message: 'Stripe is disconnected. Customers can still pay the other ways you offer.' };
  });
}
