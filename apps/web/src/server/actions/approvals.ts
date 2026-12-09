'use server';

import { revalidatePath } from 'next/cache';
import { z } from 'zod';
import { cancelReservation, completeApprovedChange, completeApprovedConfirm } from '@rental/cars/server';
import { can } from '@rental/core';
import { decideApproval } from '@rental/platform';
import type { ActionResult } from '@rental/kernel';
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
    const done = await decideApproval(db, ctx.tenant.id, { userId: ctx.user.id, role: ctx.role, mayDecide: can(ctx.role, 'approvals.decide', ctx.membership?.permissions ?? []) }, p.data.id, p.data.decision, p.data.note);
    // Run (or close) the command the request was for, through the normal command path.
    const command = done.command as { name?: string; payload?: { reservationId?: string } } | null;
    let followUp: string | null = null;
    if (command?.name === 'cars.ConfirmReservation.v1' && command.payload?.reservationId) {
      const actor = { type: 'user' as const, userId: ctx.user.id };
      try {
        if (p.data.decision === 'approved') await completeApprovedConfirm(db, ctx.tenant.id, actor, command.payload.reservationId);
        else await cancelReservation(db, ctx.tenant.id, actor, command.payload.reservationId, p.data.note ?? 'Not approved', 'declined');
      } catch (e) {
        // The decision is saved either way; say plainly what did not happen so someone can act on it.
        followUp = e instanceof Error ? e.message : 'unknown error';
      }
      revalidatePath(`/${slug}/reservations`);
    }
    // A change to a confirmed booking: applied when approved (re-checked now); nothing to undo when rejected.
    const change = done.command as { name?: string; payload?: { reservationId?: string; change?: Record<string, unknown> } } | null;
    if (change?.name === 'cars.ModifyReservation.v1' && change.payload?.reservationId && p.data.decision === 'approved') {
      try {
        await completeApprovedChange(db, ctx.tenant.id, { type: 'user', userId: ctx.user.id }, { reservationId: change.payload.reservationId, change: change.payload.change ?? {} });
      } catch (e) {
        followUp = e instanceof Error ? e.message : 'unknown error';
      }
      revalidatePath(`/${slug}/reservations`, 'layout');
    }
    revalidatePath(`/${slug}/approvals`);
    if (followUp) return { ok: true, message: `${p.data.decision === 'approved' ? 'Approved' : 'Rejected'}, but the booking could not be updated: ${followUp}` };
    return { ok: true, message: p.data.decision === 'approved' ? 'Approved' : 'Rejected' };
  });
}
