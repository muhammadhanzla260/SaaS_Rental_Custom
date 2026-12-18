'use server';

import { revalidatePath } from 'next/cache';
import { z } from 'zod';
import { disconnectWebsite, getWebsiteCredentials, saveWebsiteConnection } from '@rental/db';
import { invalid, type ActionResult } from '@rental/kernel';
import { requirePermission, requireSettingsAccess } from '../context';
import { db } from '../db';
import { syncProductsToWebsite, testWebsite, type SyncReport } from '../website-sync';
import { parseSyncUrl } from '../website-net';
import { run } from './run';

const refresh = (slug: string) => revalidatePath(`/${slug}`, 'layout');
const connectionSchema = z.object({ url: z.string().trim().min(1, 'Enter the website address.').max(300), key: z.string().trim().max(300).optional() });

/** Saves the address and key, then checks them with the website before saying it worked. */
export async function saveWebsiteConnectionAction(slug: string, input: unknown): Promise<ActionResult> {
  return run(async () => {
    const ctx = await requireSettingsAccess(slug);
    const p = connectionSchema.safeParse(input);
    if (!p.success) return invalid(p.error);
    const url = parseSyncUrl(p.data.url);
    if (!url.ok) return { ok: false, error: url.error, fieldErrors: { url: url.error } };
    await saveWebsiteConnection(db, ctx.tenant.id, ctx.actor, { url: url.url.toString(), key: p.data.key || null });
    const creds = await getWebsiteCredentials(db, ctx.tenant.id);
    refresh(slug);
    if (!creds) return { ok: false, error: 'Enter the key from your website.' };
    const test = await testWebsite(creds);
    return test.ok ? { ok: true, message: 'Connected. Your website answered and accepted the key.' } : { ok: false, error: `Saved, but the test failed: ${test.error}` };
  });
}

export async function disconnectWebsiteAction(slug: string): Promise<ActionResult> {
  return run(async () => {
    const ctx = await requireSettingsAccess(slug);
    await disconnectWebsite(db, ctx.tenant.id, ctx.actor);
    refresh(slug);
    return { ok: true, message: 'Website disconnected. Nothing on the website was changed.' };
  });
}

/** The "Sync to website" button. */
export async function syncWebsiteAction(slug: string): Promise<ActionResult<SyncReport>> {
  return run<SyncReport>(async () => {
    const ctx = await requirePermission(slug, 'catalog.manage');
    const r = await syncProductsToWebsite(ctx.tenant.id);
    refresh(slug);
    if (!r.ok) return { ok: false, error: r.error };
    return r.report.failed.length && !r.report.sent
      ? { ok: false, error: r.report.failed[0]!.error }
      : { ok: true, data: r.report, message: `Website updated: ${r.report.summary}.` };
  });
}
