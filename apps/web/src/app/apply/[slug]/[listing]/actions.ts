'use server';

import { redirect } from 'next/navigation';
import { z } from 'zod';
import { THROTTLE, throttleHit } from '@rental/db';
import { parseMajor } from '@rental/kernel';
import { submitApplication } from '@rental/property/server';
import type { ActionResult } from '@/lib/result';
import { db } from '@/server/db';
import { run } from '@/server/actions/run';
import { ActionError, clientIp, clientKey } from '@/server/context';

const text = (f: FormData, k: string) => String(f.get(k) ?? '').trim();

/** A person applies for a listed home. Bots fill the hidden "website" field; ten tries an hour per network. */
export async function applyAction(slug: string, listing: string, _: unknown, f: FormData): Promise<ActionResult> {
  return run(async () => {
    if (text(f, 'website')) throw new ActionError('Something went wrong. Please try again, or call us.');
    const wait = await throttleHit(db, `apply:${slug}:${await clientKey()}`, THROTTLE.onlineBooking);
    if (wait) throw new ActionError(`Too many applications from this network. Try again in ${Math.ceil(wait / 60)} minutes, or call us.`);
    const income = text(f, 'income').replaceAll(',', '').replace(/^\$/, '');
    if (income && !/^\d{1,7}(\.\d{1,2})?$/.test(income)) throw new ActionError('Enter your monthly income like 4500.');
    const occupants = text(f, 'occupants');
    let token: string;
    try {
      ({ token } = await submitApplication(db, slug, listing, {
        firstName: text(f, 'firstName'), lastName: text(f, 'lastName'), email: text(f, 'email'), phone: text(f, 'phone'),
        currentAddress: text(f, 'currentAddress'), moveInOn: text(f, 'moveInOn') || null, monthlyIncomeMinor: income ? parseMajor(income, 'USD').amount : null,
        employer: text(f, 'employer') || null, occupants: occupants ? Number(occupants) : 1, pets: text(f, 'pets') || null, message: text(f, 'message') || null,
        acknowledged: f.getAll('ack').map(String), screeningConsent: f.get('screeningConsent') === 'on',
      }, await clientIp()));
    } catch (e) {
      if (e instanceof z.ZodError) return { ok: false, error: e.issues[0]?.message ?? 'Check the form and try again.' };
      throw e;
    }
    redirect(`/apply/status/${token}?new=1`);
  });
}
