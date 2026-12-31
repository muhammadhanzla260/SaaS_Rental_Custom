'use server';

import { revalidatePath } from 'next/cache';
import { z } from 'zod';
import { type ActionResult, parseMajor } from '@rental/kernel';
import { vendorAddPhoto, vendorArrivedJob, vendorCompleteJob, vendorRespondJob, vendorScheduleJob, vendorSendEstimate, vendorSubmitInvoice } from '@rental/property/server';
import { db } from '@/server/db';
import { run } from '@/server/actions/run';
import { readUpload } from '@rental/platform';
import { ActionError } from '@/server/context';

const text = (f: FormData, k: string) => String(f.get(k) ?? '').trim();

/** Actions a vendor takes through the private job link. The link itself is the permission. */
async function act(token: string, fn: () => Promise<string>): Promise<ActionResult> {
  return run(async () => {
    try {
      const message = await fn();
      revalidatePath(`/job/${token}`);
      return { ok: true, message };
    } catch (e) {
      if (e instanceof z.ZodError) return { ok: false, error: e.issues[0]?.message ?? 'Check the values and try again.' };
      throw e;
    }
  });
}

export async function vendorScheduleAction(token: string, _: unknown, f: FormData) {
  return act(token, async () => { await vendorScheduleJob(db, token, text(f, 'scheduledOn')); return 'Date saved. The office and the tenant are told.'; });
}

export async function vendorAcceptAction(token: string, _: unknown, _f: FormData) {
  return act(token, async () => { await vendorRespondJob(db, token, { answer: 'accept' }); return 'Thanks. The office knows you are taking the job.'; });
}

export async function vendorDeclineAction(token: string, _: unknown, f: FormData) {
  return act(token, async () => { await vendorRespondJob(db, token, { answer: 'decline', reason: text(f, 'reason') }); return 'Thanks for letting us know. The office will find someone else.'; });
}

export async function vendorEstimateAction(token: string, _: unknown, f: FormData) {
  return act(token, async () => {
    const v = text(f, 'amount').replaceAll(',', '').replace(/^\$/, '');
    if (!/^\d{1,9}(\.\d{1,2})?$/.test(v)) throw new ActionError('Enter an amount like 450 or 450.50.');
    await vendorSendEstimate(db, token, { amountMinor: parseMajor(v, 'USD').amount, note: text(f, 'note') });
    return 'Estimate sent. The office will confirm before you start if approval is needed.';
  });
}

export async function vendorCompleteAction(token: string, _: unknown, f: FormData) {
  return act(token, async () => {
    const photos = (await Promise.all(f.getAll('photos').map(readUpload))).filter((x) => x !== null);
    await vendorCompleteJob(db, token, text(f, 'note'), photos);
    return 'Marked done. Thank you.';
  });
}

export async function vendorPhotoAction(token: string, _: unknown, f: FormData) {
  return act(token, async () => {
    const file = await readUpload(f.get('file'));
    if (!file) throw new ActionError('Choose a photo.');
    await vendorAddPhoto(db, token, file);
    return 'Photo added';
  });
}

export async function vendorInvoiceAction(token: string, _: unknown, f: FormData) {
  return act(token, async () => {
    const v = text(f, 'amount').replaceAll(',', '').replace(/^\$/, '');
    if (!/^\d{1,9}(\.\d{1,2})?$/.test(v)) throw new ActionError('Enter an amount like 450 or 450.50.');
    await vendorSubmitInvoice(db, token, { amountMinor: parseMajor(v, 'USD').amount, invoiceNumber: text(f, 'invoiceNumber'), note: text(f, 'note') }, await readUpload(f.get('file')));
    return 'Invoice sent. The office checks it and pays it.';
  });
}

export async function vendorArrivedAction(token: string) {
  return act(token, async () => { await vendorArrivedJob(db, token); return 'Arrival recorded. Thank you.'; });
}
