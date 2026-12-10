'use server';

import { revalidatePath } from 'next/cache';
import { ownerDecideApproval, portalFor } from '@rental/property/server';
import type { ActionResult } from '@rental/kernel';
import { db } from '@/server/db';
import { run } from '@/server/actions/run';
import { ActionError, getSession } from '@/server/context';

/** The owner approves or declines a repair from their portal. */
export async function ownerDecideAction(slug: string, _: unknown, f: FormData): Promise<ActionResult> {
  return run(async () => {
    const session = await getSession();
    const me = session && /^[a-z0-9-]{1,60}$/.test(slug) ? await portalFor(db, session.user.id, slug, 'owner') : null;
    if (!me) throw new ActionError('Please sign in again.');
    const decision = String(f.get('decision') ?? '');
    await ownerDecideApproval(db, me.tenant_id, me.party_id, String(f.get('id') ?? ''), { decision, note: String(f.get('note') ?? '').trim() || null });
    revalidatePath(`/owner/${slug}`);
    return { ok: true, message: decision === 'approved' ? 'Approved. Thank you.' : 'Declined. Your manager will be in touch.' };
  });
}
