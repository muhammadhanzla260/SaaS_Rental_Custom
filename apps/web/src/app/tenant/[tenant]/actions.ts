'use server';

import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { z } from 'zod';
import { parseMajor } from '@rental/kernel';
import { cancelAutopay, portalFor, tenantConfirmRepair, tenantCancelPayment, tenantEnrollAutopay, tenantRequestRepair, tenantStartPayment, tenantSubmitTestCheckout, WO_CATEGORIES } from '@rental/property/server';
import type { ActionResult } from '@/lib/result';
import { db } from '@/server/db';
import { readUpload, run } from '@/server/actions/run';
import { ActionError, clientIp, getSession } from '@/server/context';

const text = (f: FormData, k: string) => String(f.get(k) ?? '').trim();

function cents(f: FormData, k: string): number {
  const v = text(f, k).replaceAll(',', '').replace(/^\$/, '');
  if (!/^\d{1,9}(\.\d{1,2})?$/.test(v)) throw new ActionError('Enter an amount like 1800 or 1800.50.');
  return parseMajor(v, 'USD').amount;
}

async function me(slug: string) {
  const session = await getSession();
  const who = session && /^[a-z0-9-]{1,60}$/.test(slug) ? await portalFor(db, session.user.id, slug, 'tenant') : null;
  if (!who) throw new ActionError('Please sign in again.');
  return who;
}

async function act(slug: string, fn: (who: Awaited<ReturnType<typeof me>>) => Promise<string>): Promise<ActionResult> {
  return run(async () => {
    const who = await me(slug);
    try {
      const message = await fn(who);
      revalidatePath(`/tenant/${slug}`, 'layout');
      return { ok: true, message };
    } catch (e) {
      if (e instanceof z.ZodError) return { ok: false, error: e.issues[0]?.message ?? 'Check the values and try again.' };
      throw e;
    }
  });
}

/** Start a payment, then go to the checkout. */
export async function startPaymentAction(slug: string, _: unknown, f: FormData): Promise<ActionResult> {
  let id = '';
  const r = await act(slug, async (who) => {
    id = await tenantStartPayment(db, who.tenant_id, who.party_id, { leaseId: text(f, 'leaseId'), amountMinor: cents(f, 'amount') });
    return 'Opening checkout…';
  });
  if (r.ok && id) redirect(`/tenant/${slug}/pay/${id}`);
  return r;
}

export async function submitCheckoutAction(slug: string, id: string, _: unknown, f: FormData): Promise<ActionResult> {
  return act(slug, async (who) => {
    await tenantSubmitTestCheckout(db, who.tenant_id, who.party_id, id, { accountLast4: text(f, 'last4'), agree: f.get('agree') === 'on' });
    return 'Payment sent. It shows as clearing until the bank confirms it, usually in a few business days.';
  });
}

export async function cancelPaymentAction(slug: string, id: string, _: unknown, f: FormData): Promise<ActionResult> {
  void f;
  const r = await act(slug, async (who) => {
    await tenantCancelPayment(db, who.tenant_id, who.party_id, id);
    return 'Payment cancelled.';
  });
  if (r.ok) redirect(`/tenant/${slug}`);
  return r;
}

export async function enrollAutopayAction(slug: string, _: unknown, f: FormData): Promise<ActionResult> {
  return act(slug, async (who) => {
    await tenantEnrollAutopay(db, who.tenant_id, who.party_id, {
      leaseId: text(f, 'leaseId'), day: Number(text(f, 'day')), maxMinor: cents(f, 'max'), accountLast4: text(f, 'last4'),
      agree: (f.get('agree') === 'on') as true, ip: await clientIp(),
    });
    return 'Autopay is set up. You can cancel it here at any time.';
  });
}

export async function cancelMyAutopayAction(slug: string, _: unknown, f: FormData): Promise<ActionResult> {
  return act(slug, async (who) => {
    await cancelAutopay(db, who.tenant_id, { partyId: who.party_id }, z.uuid().parse(text(f, 'id')));
    return 'Autopay cancelled.';
  });
}

/** The tenant reports a repair, with up to three photos. */
export async function requestRepairAction(slug: string, _: unknown, f: FormData): Promise<ActionResult> {
  return act(slug, async (who) => {
    const photos = [];
    for (const p of f.getAll('photos')) { const file = await readUpload(p); if (file) photos.push(file); }
    const wo = await tenantRequestRepair(db, who.tenant_id, who.party_id, {
      title: text(f, 'title'), description: text(f, 'description') || null, category: z.enum(WO_CATEGORIES).catch('general').parse(text(f, 'category')),
      urgent: f.get('urgent') === 'on', permissionToEnter: f.get('enter') === 'on', entryNote: text(f, 'entryNote') || null,
    }, photos);
    return `Sent as ${wo.number}. The office will be in touch.`;
  });
}

/** The tenant answers "Is it fixed?" for a finished repair. "Not fixed" opens the job again. */
export async function confirmRepairAction(slug: string, _: unknown, f: FormData): Promise<ActionResult> {
  return act(slug, async (who) => {
    const fixed = text(f, 'fixed') === 'yes';
    await tenantConfirmRepair(db, who.tenant_id, who.party_id, z.uuid().parse(text(f, 'id')), { fixed, feedback: text(f, 'feedback') || undefined });
    return fixed ? 'Thank you. The job is closed.' : 'Thank you. The office will send someone back.';
  });
}
