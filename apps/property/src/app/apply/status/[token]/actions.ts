'use server';

import { revalidatePath } from 'next/cache';
import { z } from 'zod';
import type { ActionResult } from '@rental/kernel';
import { applicationFeeStripe, applicationFeeSync, applicationFeeTestPay } from '@rental/property/server';
import { db } from '@/server/db';
import { run } from '@/server/actions/run';

/** The applicant pays the application fee through their private status link. The link itself is the permission. */
async function pay<T>(token: string, fn: () => Promise<ActionResult<T>>): Promise<ActionResult<T>> {
  return run(async () => {
    try {
      const r = await fn();
      revalidatePath(`/apply/status/${token}`);
      return r;
    } catch (e) {
      if (e instanceof z.ZodError) return { ok: false, error: e.issues[0]?.message ?? 'Check the form and try again.' };
      throw e;
    }
  });
}

export async function feePayAction(token: string, _: unknown, f: FormData): Promise<ActionResult> {
  return pay(token, async () => {
    await applicationFeeTestPay(db, token, { accountLast4: String(f.get('last4') ?? ''), agree: f.get('agree') === 'on' });
    return { ok: true as const, message: 'Payment sent. Thank you!' };
  });
}

/** Stripe: the secret its own form needs. */
export async function feeStripeAction(token: string) {
  return pay(token, async () => ({ ok: true as const, data: await applicationFeeStripe(db, token) }));
}

export async function feeSyncAction(token: string) {
  return pay(token, async () => { await applicationFeeSync(db, token, true); return { ok: true as const, data: true }; });
}
