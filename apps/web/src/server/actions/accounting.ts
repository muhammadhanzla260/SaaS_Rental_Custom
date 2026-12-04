'use server';

import { revalidatePath } from 'next/cache';
import { accountingSettingsSchema, accountingTokens, disconnectAccounting, saveAccountingSettings } from '@rental/db';
import { qboAuthorizeUrl, qboClient, quickbooksConfigured, refreshQboTokens, revokeQbo, signQboState, syncQuickBooks } from '@rental/payments';
import { refreshAccountingTokens } from '@rental/db';
import { invalid, type ActionResult } from '@/lib/result';
import { requireSettingsAccess } from '../context';
import { db } from '../db';
import { run } from './run';

const refresh = (slug: string) => revalidatePath(`/${slug}/settings/accounting`);

/** "Connect QuickBooks": a signed, 10-minute link to Intuit's own sign-in. */
export async function startQuickbooksAction(slug: string): Promise<ActionResult<{ url: string }>> {
  return run<{ url: string }>(async () => {
    const ctx = await requireSettingsAccess(slug);
    if (!quickbooksConfigured()) return { ok: false, error: 'QuickBooks is not set up on this server yet (QBO_CLIENT_ID and QBO_CLIENT_SECRET).' };
    const base = process.env.APP_URL || process.env.BETTER_AUTH_URL || '';
    return { ok: true, data: { url: await qboAuthorizeUrl(signQboState({ tenantId: ctx.tenant.id, slug, userId: ctx.user.id }), `${base}/api/quickbooks/callback`) } };
  });
}

export async function saveAccountingSettingsAction(slug: string, input: unknown): Promise<ActionResult> {
  return run(async () => {
    const ctx = await requireSettingsAccess(slug);
    const p = accountingSettingsSchema.safeParse(input);
    if (!p.success) return invalid(p.error);
    if (p.data.enabled && !p.data.incomeAccountId) return { ok: false, error: 'Choose the income account for rentals before switching sending on.' };
    await saveAccountingSettings(db, ctx.tenant.id, ctx.actor, p.data);
    refresh(slug);
    return { ok: true, message: p.data.enabled ? 'Saved. Rent Hatch sends to QuickBooks every 10 minutes, or now with "Sync now".' : 'Saved. Sending is off.' };
  });
}

/** The QuickBooks accounts, for the owner's choices (income, where payments go, gift cards, tax). */
export async function quickbooksAccountsAction(slug: string): Promise<ActionResult<{ id: string; name: string; type: string; subType: string | null }[]>> {
  return run<{ id: string; name: string; type: string; subType: string | null }[]>(async () => {
    const ctx = await requireSettingsAccess(slug);
    const t = await accountingTokens(db, ctx.tenant.id);
    if (!t) return { ok: false, error: 'QuickBooks is not connected.' };
    const qbo = qboClient({ env: t.environment, realmId: t.realmId, token: () => refreshAccountingTokens(db, ctx.tenant.id, (rt) => refreshQboTokens(rt)) });
    const list = await qbo.accounts();
    return { ok: true, data: list.map((a) => ({ id: a.Id, name: a.Name, type: a.AccountType, subType: a.AccountSubType ?? null })).sort((a, b) => a.name.localeCompare(b.name)) };
  });
}

export async function syncQuickbooksNowAction(slug: string): Promise<ActionResult> {
  return run(async () => {
    const ctx = await requireSettingsAccess(slug);
    const r = await syncQuickBooks(db, ctx.tenant.id, { force: false });
    refresh(slug);
    return r.failed && !r.sent ? { ok: false, error: r.message } : { ok: true, message: r.message };
  });
}

export async function disconnectQuickbooksAction(slug: string): Promise<ActionResult> {
  return run(async () => {
    const ctx = await requireSettingsAccess(slug);
    const t = await accountingTokens(db, ctx.tenant.id);
    if (t) await revokeQbo(t.refreshToken).catch((e) => console.error('[qbo revoke]', (e as Error).message));
    await disconnectAccounting(db, ctx.tenant.id, ctx.actor);
    refresh(slug);
    return { ok: true, message: 'QuickBooks is disconnected. Nothing more is sent; what was sent stays in QuickBooks.' };
  });
}
