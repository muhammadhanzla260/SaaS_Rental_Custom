'use server';

/** Driver documents (C4): add at the counter, verify or reject, reveal a full number (logged). */
import { revalidatePath } from 'next/cache';
import { z } from 'zod';
import { addDriverDocument, decideDriverDocument, revealDocumentNumber } from '@rental/cars/server';
import { invalid, type ActionResult } from '@rental/kernel';
import { requirePermission } from '../context';
import { db } from '../db';
import { run } from './run';
import { readUpload } from '@rental/platform';

const UUID = /^[0-9a-f-]{36}$/i;

const form = z.object({
  reservationId: z.string().uuid(),
  customerId: z.string().uuid().optional(),
  reservationDriverId: z.string().uuid().optional(),
  kind: z.string(),
  number: z.string(),
  issuingCountry: z.string().optional(),
  fullName: z.string().optional(),
  dateOfBirth: z.string().optional(),
  issuedOn: z.string().optional(),
  expiresOn: z.string().optional(),
  verifiedNow: z.boolean(),
});

/** FormData: the fields above plus optional `front` and `back` photos. */
export async function addDocumentAction(slug: string, fd: FormData): Promise<ActionResult> {
  return run(async () => {
    const ctx = await requirePermission(slug, 'kyc.view');
    const str = (k: string) => {
      const v = fd.get(k);
      return typeof v === 'string' && v.trim() ? v.trim() : undefined;
    };
    const parsed = form.safeParse({
      reservationId: str('reservationId'), customerId: str('customerId'), reservationDriverId: str('reservationDriverId'), kind: str('kind'), number: str('number') ?? '',
      issuingCountry: str('issuingCountry'), fullName: str('fullName'), dateOfBirth: str('dateOfBirth'), issuedOn: str('issuedOn'), expiresOn: str('expiresOn'), verifiedNow: fd.get('verifiedNow') === '1',
    });
    if (!parsed.success) return invalid(parsed.error);
    const { reservationId, ...input } = parsed.data;
    // Checking the original at the counter is verifying: only people allowed to verify may tick it.
    if (input.verifiedNow) await requirePermission(slug, 'kyc.verify');
    try {
      await addDriverDocument(db, ctx.tenant.id, ctx.actor, { ...input, kind: input.kind as never, source: 'counter' }, { front: await readUpload(fd.get('front')), back: await readUpload(fd.get('back')) });
    } catch (e) {
      if (e instanceof z.ZodError) return invalid(e);
      throw e;
    }
    revalidatePath(`/${slug}/reservations/${reservationId}`);
    return { ok: true, message: input.verifiedNow ? 'Document added and verified' : 'Document added; waiting for a check' };
  });
}

export async function decideDocumentAction(slug: string, reservationId: string, documentId: string, decision: 'verified' | 'rejected', reason?: string): Promise<ActionResult> {
  return run(async () => {
    const ctx = await requirePermission(slug, 'kyc.verify');
    if (!UUID.test(documentId)) return { ok: false, error: 'Document not found.' };
    await decideDriverDocument(db, ctx.tenant.id, ctx.actor, documentId, decision, reason);
    revalidatePath(`/${slug}/reservations/${reservationId}`);
    return { ok: true, message: decision === 'verified' ? 'Verified' : 'Rejected' };
  });
}

export async function revealNumberAction(slug: string, documentId: string): Promise<ActionResult<{ number: string }>> {
  return run(async () => {
    const ctx = await requirePermission(slug, 'kyc.view');
    if (!UUID.test(documentId)) return { ok: false, error: 'Document not found.' };
    return { ok: true, data: { number: await revealDocumentNumber(db, ctx.tenant.id, ctx.actor, documentId) } };
  });
}
