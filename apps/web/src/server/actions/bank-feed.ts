'use server';

import { revalidatePath } from 'next/cache';
import { z } from 'zod';
import { parseMajor } from '@rental/kernel';
import {
  assignFeedAccount, bankFeedLinkToken, connectBankFeed, disconnectBankFeed, importStatementFromFeed, markBankFeedReconnected, syncBankFeed,
} from '@rental/property/server';
import type { ActionResult } from '@/lib/result';
import { db } from '@/server/db';
import { ActionError, requirePermission } from '@/server/context';
import { run } from './run';

type Ctx = Awaited<ReturnType<typeof requirePermission>>;

/** Bank connection is money: only people who may handle money can connect, sync or remove it. */
async function act<T = undefined>(slug: string, fn: (ctx: Ctx) => Promise<{ message?: string; data?: T }>): Promise<ActionResult<T>> {
  return run(async () => {
    const ctx = await requirePermission(slug, 'property.money');
    if (!ctx.tenant.verticals.includes('property')) throw new ActionError('This workspace does not manage property.');
    try {
      const r = await fn(ctx);
      revalidatePath(`/${slug}/property`, 'layout');
      return { ok: true, message: r.message, data: r.data };
    } catch (e) {
      if (e instanceof z.ZodError) return { ok: false, error: e.issues[0]?.message ?? 'Check the values and try again.' };
      throw e;
    }
  });
}

const text = (f: FormData, k: string) => String(f.get(k) ?? '').trim();
const cents = (f: FormData, k: string) => {
  const v = text(f, k).replaceAll(',', '').replace(/^\$/, '');
  if (!/^-?\d{1,9}(\.\d{1,2})?$/.test(v)) throw new ActionError('Enter amounts like 12500 or 12500.50.');
  return parseMajor(v, 'USD').amount;
};

/** Opens Plaid in the browser: a new connection, or a reconnect of feedId. */
export async function bankFeedLinkTokenAction(slug: string, feedId?: string) {
  return act<{ token: string }>(slug, async (ctx) => ({ data: { token: await bankFeedLinkToken(db, ctx.tenant.id, ctx.actor, feedId) } }));
}

export async function connectBankFeedAction(slug: string, publicToken: string, institution: string | null) {
  return act(slug, async (ctx) => {
    await connectBankFeed(db, ctx.tenant.id, ctx.actor, { publicToken, institution });
    return { message: 'Bank connected. Now say which account is your trust account.' };
  });
}

export async function bankFeedReconnectedAction(slug: string, feedId: string) {
  return act(slug, async (ctx) => {
    await markBankFeedReconnected(db, ctx.tenant.id, ctx.actor, feedId);
    const r = await syncBankFeed(db, ctx.tenant.id, feedId);
    return { message: `Reconnected. ${r.added} new bank line(s).` };
  });
}

export async function assignFeedAccountAction(slug: string, _: unknown, f: FormData) {
  return act(slug, async (ctx) => {
    const target = text(f, 'bankAccountId');
    const matched = await assignFeedAccount(db, ctx.tenant.id, ctx.actor, text(f, 'id'), target || null);
    return { message: target ? `Saved.${matched ? ` ${matched} payment(s) marked deposited from the bank.` : ''}` : 'Saved: this account is not used.' };
  });
}

export async function syncBankFeedAction(slug: string, _: unknown, f: FormData) {
  return act(slug, async (ctx) => {
    const r = await syncBankFeed(db, ctx.tenant.id, text(f, 'id'));
    return { message: `Synced: ${r.added} new bank line(s)${r.matched ? `, ${r.matched} payment(s) marked deposited` : ''}.` };
  });
}

export async function disconnectBankFeedAction(slug: string, _: unknown, f: FormData) {
  return act(slug, async (ctx) => {
    await disconnectBankFeed(db, ctx.tenant.id, ctx.actor, text(f, 'id'));
    return { message: 'Bank disconnected. Lines already brought in stay for your records.' };
  });
}

export async function importFeedStatementAction(slug: string, _: unknown, f: FormData) {
  return act(slug, async (ctx) => {
    const r = await importStatementFromFeed(db, ctx.tenant.id, ctx.actor, { period: text(f, 'period'), opening: cents(f, 'opening'), closing: cents(f, 'closing') });
    return { message: `Imported from the bank feed. ${r.matched} line(s) matched to your books.` };
  });
}
