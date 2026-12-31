'use server';

import { revalidatePath } from 'next/cache';
import { z } from 'zod';
import { ownerDecideApproval, type OWNER_UPLOAD_KINDS, ownerUploadDocuments, portalFor } from '@rental/property/server';
import { readUpload, throttleHit } from '@rental/platform';
import type { ActionResult } from '@rental/kernel';
import { db } from '@/server/db';
import { run } from '@/server/actions/run';
import { ActionError, getSession } from '@/server/context';

/** Uploads an owner may send in an hour. */
const OWNER_UPLOADS = { limit: 30, windowSec: 3600, blockSec: 3600 };

/** The owner approves or declines a repair from their portal. */
export async function ownerDecideAction(slug: string, _: unknown, f: FormData): Promise<ActionResult> {
  return run(async () => {
    const session = await getSession();
    const me = session && /^[a-z0-9-]{1,60}$/.test(slug) ? await portalFor(db, session.user.id, slug, 'owner') : null;
    if (!me) throw new ActionError('Please sign in again.');
    const decision = String(f.get('decision') ?? '');
    await ownerDecideApproval(db, me.tenant_id, me.party_id, String(f.get('id') ?? ''), { decision, note: String(f.get('note') ?? '').trim() || null });
    revalidatePath(`/owner/${slug}`, 'layout');
    return { ok: true, message: decision === 'approved' ? 'Approved. Thank you.' : 'Declined. Your manager will be in touch.' };
  });
}

/** The owner sends photos or papers. The office sees them at once; nothing is published by itself. */
export async function ownerUploadAction(slug: string, _: unknown, f: FormData): Promise<ActionResult> {
  return run(async () => {
    const session = await getSession();
    const me = session && /^[a-z0-9-]{1,60}$/.test(slug) ? await portalFor(db, session.user.id, slug, 'owner') : null;
    if (!me) throw new ActionError('Please sign in again.');
    const wait = await throttleHit(db, `owner-upload:${me.tenant_id}:${me.party_id}`, OWNER_UPLOADS);
    if (wait) throw new ActionError(`That is a lot of uploads. Try again in ${Math.ceil(wait / 60)} minutes.`);
    const files = (await Promise.all(f.getAll('files').map(readUpload))).filter((x) => x !== null);
    try {
      await ownerUploadDocuments(db, me.tenant_id, me.party_id, {
        propertyId: String(f.get('propertyId') ?? '') || null, kind: String(f.get('kind') ?? '') as (typeof OWNER_UPLOAD_KINDS)[number], title: String(f.get('title') ?? '').trim() || undefined,
      }, files);
    } catch (e) {
      if (e instanceof z.ZodError) return { ok: false, error: e.issues[0]?.message ?? 'Check the form and try again.' };
      throw e;
    }
    revalidatePath(`/owner/${slug}`);
    return { ok: true, message: `Sent. ${me.business} can see ${files.length === 1 ? 'it' : 'them'} now.` };
  });
}
