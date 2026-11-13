'use server';

import { revalidatePath } from 'next/cache';
import { z } from 'zod';
import { decideApproval } from '@rental/db';
import type { ActionResult } from '@/lib/result';
import { requirePermission } from '../context';
import { db } from '../db';
import { run } from './run';

const input = z.object({
  id: z.string().uuid(),
  decision: z.enum(['approved', 'rejected']),
  note: z.string().trim().max(1000).optional(),
});

/** Approve or reject one request in the approvals inbox. The database service checks rank, self-approval and double clicks. */
export async function decideApprovalAction(slug: string, raw: unknown): Promise<ActionResult> {
  return run(async () => {
    const p = input.safeParse(raw);
    if (!p.success) return { ok: false, error: 'Unknown request.' };
    const ctx = await requirePermission(slug, 'approvals.decide');
    await decideApproval(db, ctx.tenant.id, { userId: ctx.user.id, role: ctx.role, permissions: ctx.membership?.permissions ?? [] }, p.data.id, p.data.decision, p.data.note);
    revalidatePath(`/${slug}/approvals`);
    return { ok: true, message: p.data.decision === 'approved' ? 'Approved' : 'Rejected' };
  });
}
