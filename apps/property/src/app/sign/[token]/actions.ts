'use server';

import { revalidatePath } from 'next/cache';
import { z } from 'zod';
import { signLease } from '@rental/property/server';
import type { ActionResult } from '@rental/kernel';
import { db } from '@/server/db';
import { run } from '@/server/actions/run';
import { clientIp } from '@/server/context';

/** The tenant signs the lease through their private link. The link itself is the permission. */
export async function signLeaseAction(token: string, _: unknown, f: FormData): Promise<ActionResult> {
  return run(async () => {
    try {
      await signLease(db, token, { name: String(f.get('name') ?? ''), acknowledged: f.getAll('ack').map(String), agree: f.get('agree') === 'on', ip: await clientIp() });
    } catch (e) {
      if (e instanceof z.ZodError) return { ok: false, error: e.issues[0]?.message ?? 'Check the form and try again.' };
      throw e;
    }
    revalidatePath(`/sign/${token}`);
    return { ok: true, message: 'Signed. A copy of the certificate is in your tenant portal.' };
  });
}
