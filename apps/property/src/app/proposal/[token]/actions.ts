'use server';

import { revalidatePath } from 'next/cache';
import { z } from 'zod';
import { declineOwnerAgreement, markOwnerAgreementViewed, signOwnerAgreement } from '@rental/property/server';
import type { ActionResult } from '@rental/kernel';
import { db } from '@/server/db';
import { run } from '@/server/actions/run';
import { clientIp } from '@/server/context';

/** The owner answers through their private link. The link itself is the permission. */
async function answer(token: string, fn: () => Promise<unknown>, message: string): Promise<ActionResult> {
  return run(async () => {
    try {
      await fn();
    } catch (e) {
      if (e instanceof z.ZodError) return { ok: false, error: e.issues[0]?.message ?? 'Check the form and try again.' };
      throw e;
    }
    revalidatePath(`/proposal/${token}`);
    return { ok: true, message };
  });
}

export async function signAgreementAction(token: string, _: unknown, f: FormData): Promise<ActionResult> {
  const ip = await clientIp();
  return answer(token, () => signOwnerAgreement(db, token, { name: String(f.get('name') ?? ''), title: String(f.get('title') ?? ''), agree: f.get('agree') === 'on', ip }), 'Signed. Thank you!');
}

export async function declineAgreementAction(token: string, _: unknown, f: FormData): Promise<ActionResult> {
  return answer(token, () => declineOwnerAgreement(db, token, String(f.get('reason') ?? '')), 'Thank you for telling us.');
}

export async function agreementOpenedAction(token: string): Promise<void> {
  // Only a note for the team: never an error for the owner.
  await markOwnerAgreementViewed(db, String(token)).catch(() => {});
}
