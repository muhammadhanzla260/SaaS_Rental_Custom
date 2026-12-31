'use server';

import { revalidatePath } from 'next/cache';
import { z } from 'zod';
import type { ActionResult } from '@rental/kernel';
import { payLinkStripe, payLinkSync, payLinkTestPay } from '@rental/property/server';
import { db } from '@/server/db';
import { run } from '@/server/actions/run';

/** The owner pays through their private link. The link itself is the permission. */
async function pay<T>(token: string, fn: () => Promise<ActionResult<T>>): Promise<ActionResult<T>> {
  return run(async () => {
    try {
      const r = await fn();
      revalidatePath(`/pay/${token}`);
      return r;
    } catch (e) {
      if (e instanceof z.ZodError) return { ok: false, error: e.issues[0]?.message ?? 'Check the form and try again.' };
      throw e;
    }
  });
}

export async function payAction(token: string, _: unknown, f: FormData): Promise<ActionResult> {
  return pay(token, async () => {
    await payLinkTestPay(db, token, { accountLast4: String(f.get('last4') ?? ''), agree: f.get('agree') === 'on' });
    return { ok: true as const, message: 'Payment sent. Thank you!' };
  });
}

/** Stripe: the secret its own form needs. */
export async function stripeAction(token: string) {
  return pay(token, async () => ({ ok: true as const, data: await payLinkStripe(db, token) }));
}

export async function syncAction(token: string) {
  return pay(token, async () => { await payLinkSync(db, token, true); return { ok: true as const, data: true }; });
}
