'use server';

import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { z } from 'zod';
import { type ActionResult, parseMajor } from '@rental/kernel';
import { cancelAutopay, portalFor, stripeAutopaySetup, stripeCheckout, syncStripePayment, tenantConfirmRepair, tenantCancelPayment, tenantEnrollAutopay, tenantDecideRenewal, tenantRequestRepair, tenantStartPayment, tenantSubmitTestCheckout, WO_CATEGORIES } from '@rental/property/server';
import { db } from '@/server/db';
import { run } from '@/server/actions/run';
import { readUpload, throttleHit } from '@rental/platform';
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

/** Like act, but hands data back to the page (a Stripe client secret) instead of a message. */
async function actData<T>(slug: string, fn: (who: Awaited<ReturnType<typeof me>>) => Promise<T>): Promise<ActionResult<T>> {
  return run(async () => {
    const who = await me(slug);
    try {
      const data = await fn(who);
      revalidatePath(`/tenant/${slug}`, 'layout');
      return { ok: true, data };
    } catch (e) {
      if (e instanceof z.ZodError) return { ok: false, error: e.issues[0]?.message ?? 'Check the values and try again.' };
      throw e;
    }
  });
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
    id = await tenantStartPayment(db, who.tenant_id, who.party_id, { leaseId: text(f, 'leaseId'), amountMinor: cents(f, 'amount'), again: f.get('again') === 'on' });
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

/** Stripe: the bank-transfer form for a payment the tenant started. */
export async function stripeCheckoutAction(slug: string, id: string) {
  return actData(slug, (who) => stripeCheckout(db, who.tenant_id, who.party_id, id));
}

/** Stripe: ask Stripe what happened to the payment (the answer is the same one a webhook would bring). */
export async function syncPaymentAction(slug: string, id: string) {
  return actData(slug, async (who) => { await syncStripePayment(db, who.tenant_id, who.party_id, id); return true; });
}

/** Stripe: start saving a bank account for autopay. */
export async function stripeAutopaySetupAction(slug: string, leaseId: string) {
  return actData(slug, (who) => stripeAutopaySetup(db, who.tenant_id, who.party_id, leaseId));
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
      leaseId: text(f, 'leaseId'), day: Number(text(f, 'day')), maxMinor: cents(f, 'max'), accountLast4: text(f, 'last4') || undefined, setupIntentId: text(f, 'setupIntentId') || undefined,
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

/** Reports a tenant may send in an hour (a resend after bad signal counts too). */
const REPAIR_REPORTS = { limit: 20, windowSec: 3600, blockSec: 3600 };

/** The tenant reports a repair, with one to three photos. Sending the same form again gives back the same ticket. */
export async function requestRepairAction(slug: string, f: FormData): Promise<ActionResult<{ id: string; number: string }>> {
  return actData(slug, async (who) => {
    const wait = await throttleHit(db, `tenant-repair:${who.tenant_id}:${who.party_id}`, REPAIR_REPORTS);
    if (wait) throw new ActionError('That is a lot of reports. Please call the office.');
    const photos = [];
    for (const p of f.getAll('photos')) { const file = await readUpload(p); if (file) photos.push(file); }
    const wo = await tenantRequestRepair(db, who.tenant_id, who.party_id, {
      title: text(f, 'title'), description: text(f, 'description') || null, category: z.enum(WO_CATEGORIES).catch('general').parse(text(f, 'category')),
      urgent: f.get('urgent') === 'on', permissionToEnter: f.get('enter') === 'on', entryNote: text(f, 'entryNote') || null, requestKey: text(f, 'requestKey') || null,
    }, photos);
    return { id: wo.id, number: wo.number };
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

/** The tenant accepts or turns down the renewal they were offered. */
export async function renewalAnswerAction(slug: string, _: unknown, f: FormData): Promise<ActionResult> {
  return act(slug, async (who) => {
    const answer = z.enum(['accepted', 'declined']).parse(text(f, 'answer'));
    await tenantDecideRenewal(db, who.tenant_id, who.party_id, text(f, 'id'), answer);
    return answer === 'accepted' ? 'Renewed. Thank you for staying!' : 'We have let your manager know.';
  });
}
