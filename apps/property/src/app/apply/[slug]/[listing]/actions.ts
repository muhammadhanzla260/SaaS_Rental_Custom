'use server';

import { redirect } from 'next/navigation';
import { z } from 'zod';
import { THROTTLE, throttleHit } from '@rental/platform';
import { type ActionResult, parseMajor } from '@rental/kernel';
import { submitApplication } from '@rental/property/server';
import { db } from '@/server/db';
import { run } from '@/server/actions/run';
import { ActionError, clientIp, clientKey } from '@/server/context';
import { formError } from '@/server/form-error';

const LABELS = {
  firstName: 'First name', lastName: 'Last name', email: 'Email', phone: 'Phone', currentAddress: 'Where you live now', moveInOn: 'Move-in date',
  monthlyIncomeMinor: 'Monthly income', employer: 'Employer', occupants: 'People who will live here', pets: 'Pets', message: 'Message',
};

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
      if (e instanceof z.ZodError) return { ok: false, error: formError(e, LABELS) };
      throw e;
    }
    redirect(`/apply/status/${token}?new=1`);
  });
}
