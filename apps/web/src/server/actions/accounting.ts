'use server';

import { revalidatePath } from 'next/cache';
import {
  accountingHealth, accountingSettingsInputSchema, accountingTokens, disconnectAccounting, queueAccountingBackfill, refreshAccountingTokens, retryAccountingNow,
  saveAccountingSettings,
} from '@rental/db';
import {
  previewQuickbooksImport, qboAuthorizeUrl, qboClient, quickbooksConfigured, refreshQboTokens, revokeQbo, runQuickbooksImport, signQboState, syncQuickBooks,
  type ImportPreview, type ImportResult,
} from '@rental/payments';
import { z } from 'zod';
import { invalid, type ActionResult } from '@rental/kernel';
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

/** Advanced: account overrides, the start date and pausing. Nothing to choose first: Rent Hatch filled it all in. */
export async function saveAccountingSettingsAction(slug: string, input: unknown): Promise<ActionResult> {
  return run(async () => {
    const ctx = await requireSettingsAccess(slug);
    const p = accountingSettingsInputSchema.safeParse(input);
    if (!p.success) return invalid(p.error);
    await saveAccountingSettings(db, ctx.tenant.id, ctx.actor, p.data);
    refresh(slug);
    return { ok: true, message: p.data.enabled ? 'Saved.' : 'Saved. Sending is paused until you switch it back on.' };
  });
}

/** The QuickBooks accounts, for the Advanced overrides. */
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

type SyncData = { waiting: number; attention: number };

async function syncNow(slug: string, opts: { recheckSetup?: boolean; retry?: boolean } = {}): Promise<ActionResult<SyncData>> {
  const ctx = await requireSettingsAccess(slug);
  if (opts.retry) await retryAccountingNow(db, ctx.tenant.id);
  const r = await syncQuickBooks(db, ctx.tenant.id, { userId: ctx.user.id, recheckSetup: opts.recheckSetup, budgetMs: 40_000 });
  const h = await accountingHealth(db, ctx.tenant.id);
  refresh(slug);
  const data = { waiting: h.waiting, attention: h.attention.length };
  return r.failed && !r.sent ? { ok: false, error: r.message } : { ok: true, message: r.message, data };
}

export async function syncQuickbooksNowAction(slug: string): Promise<ActionResult<SyncData>> {
  return run<SyncData>(() => syncNow(slug));
}

/** "Retry now": everything waiting after a QuickBooks problem is sent again straight away. */
export async function retryQuickbooksAction(slug: string): Promise<ActionResult<SyncData>> {
  return run<SyncData>(() => syncNow(slug, { retry: true }));
}

/** "Check setup again": look for every account and item in QuickBooks once more (someone deleted one there). */
export async function recheckQuickbooksSetupAction(slug: string): Promise<ActionResult<SyncData>> {
  return run<SyncData>(() => syncNow(slug, { recheckSetup: true }));
}

/** "Send past records from date X": queue them; the page then sends in rounds with a progress bar. */
export async function backfillQuickbooksAction(slug: string, from: string): Promise<ActionResult<{ queued: number }>> {
  return run<{ queued: number }>(async () => {
    const ctx = await requireSettingsAccess(slug);
    const d = z.iso.date().safeParse(from);
    if (!d.success) return { ok: false, error: 'Choose a date.' };
    if (d.data > new Date().toISOString().slice(0, 10)) return { ok: false, error: 'Choose a date in the past.' };
    const queued = await queueAccountingBackfill(db, ctx.tenant.id, d.data);
    refresh(slug);
    return { ok: true, data: { queued }, message: queued ? `${queued} records queued for QuickBooks.` : 'Nothing to send from that date.' };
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

// ---- bring orders in from QuickBooks --------------------------------------------------------------------------------

const importInput = z.object({
  from: z.iso.date(),
  mapping: z.record(z.string().max(64), z.union([
    z.object({ kind: z.literal('product'), productId: z.string().uuid() }),
    z.object({ kind: z.enum(['travel', 'waiver', 'discount', 'misc', 'custom']) }),
  ])).default({}),
});

/** Read QuickBooks from a date and show what would come in. Nothing is saved. */
export async function previewQuickbooksImportAction(slug: string, input: unknown): Promise<ActionResult<ImportPreview>> {
  return run<ImportPreview>(async () => {
    const ctx = await requireSettingsAccess(slug);
    const p = importInput.safeParse(input);
    if (!p.success) return { ok: false, error: 'Choose a date.' };
    if (!(await accountingTokens(db, ctx.tenant.id))) return { ok: false, error: 'Connect QuickBooks first.' };
    return { ok: true, data: await previewQuickbooksImport(db, ctx.tenant.id, p.data.from, p.data.mapping) };
  });
}

/** Import what the preview showed (same date and item choices). Safe to press twice. */
export async function importFromQuickbooksAction(slug: string, input: unknown): Promise<ActionResult<ImportResult>> {
  return run<ImportResult>(async () => {
    const ctx = await requireSettingsAccess(slug);
    const p = importInput.safeParse(input);
    if (!p.success) return { ok: false, error: 'Choose a date.' };
    const r = await runQuickbooksImport(db, ctx.tenant.id, { from: p.data.from, mapping: p.data.mapping, userId: ctx.user.id });
    refresh(slug);
    revalidatePath(`/${slug}/orders`);
    return { ok: true, data: r, message: r.message };
  });
}
