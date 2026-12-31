'use server';

import { z } from 'zod';
import { readUpload, THROTTLE, throttleHit } from '@rental/platform';
import { type ActionResult, parseMajor } from '@rental/kernel';
import { submitOwnerInquiry } from '@rental/property/server';
import { db } from '@/server/db';
import { run } from '@/server/actions/run';
import { ActionError, clientKey } from '@/server/context';
import { formError } from '@/server/form-error';

const LABELS = {
  name: 'Your name', email: 'Email', phone: 'Phone', propertyAddress: 'Property street', city: 'City', region: 'State', beds: 'Bedrooms', baths: 'Bathrooms',
  sqft: 'Square feet', homes: 'Number of homes', rentEstimateMinor: 'Current rent', notes: 'Tell us about the home', photos: 'Photos', papers: 'Papers',
};

const uploads = async (f: FormData, k: string) => (await Promise.all(f.getAll(k).map(readUpload))).filter((x) => x !== null);
const text = (f: FormData, k: string) => String(f.get(k) ?? '').trim();

/** An owner asks about management. Bots fill the hidden "website" field; a few tries an hour per network. */
export async function ownerInquiryAction(slug: string, _: unknown, f: FormData): Promise<ActionResult<{ href: string }>> {
  return run(async () => {
    if (text(f, 'website')) throw new ActionError('Something went wrong. Please try again, or call us.');
    const wait = await throttleHit(db, `owner-inquiry:${slug}:${await clientKey()}`, THROTTLE.onlineBooking);
    if (wait) throw new ActionError(`Too many messages from this network. Try again in ${Math.ceil(wait / 60)} minutes, or call us.`);
    const rent = text(f, 'rent').replaceAll(',', '').replace(/^\$/, '');
    if (rent && !/^\d{1,6}(\.\d{1,2})?$/.test(rent)) throw new ActionError('Enter the current rent like 1800, or leave it empty.');
    const size = (k: string, label: string, int = false) => {
      const v = text(f, k);
      if (!v) return null;
      if (!(int ? /^\d{1,6}$/ : /^\d{1,2}(\.5)?$/).test(v.replaceAll(',', ''))) throw new ActionError(`${label}: enter a number${int ? '' : ' like 3 or 2.5'}, or leave it empty.`);
      return Number(v.replaceAll(',', ''));
    };
    const beds = size('beds', 'Bedrooms'), baths = size('baths', 'Bathrooms'), sqft = size('sqft', 'Square feet', true);
    const homes = text(f, 'homes') || '1';
    if (!/^\d{1,3}$/.test(homes)) throw new ActionError('Enter the number of homes.');
    try {
      const id = await submitOwnerInquiry(db, slug, {
        name: text(f, 'name'), email: text(f, 'email'), phone: text(f, 'phone') || undefined, propertyAddress: text(f, 'propertyAddress') || undefined,
        homes: Number(homes), rentEstimateMinor: rent ? parseMajor(rent, 'USD').amount : null, notes: text(f, 'message') || undefined,
        setup: { city: text(f, 'city') || undefined, region: text(f, 'region') || undefined }, beds, baths, sqft,
      }, { photos: await uploads(f, 'photos'), papers: await uploads(f, 'papers') });
      if (!id) throw new ActionError('This page is not available.');
    } catch (e) {
      if (e instanceof z.ZodError) return { ok: false, error: formError(e, LABELS) };
      throw e;
    }
    // A page that stays, not only a toast, so a second tap never makes a second lead (QA DR-R04).
    return { ok: true, message: 'Thank you. We will be in touch within one business day.', data: { href: `/rentals/${slug}/owners?sent=1` } };
  });
}
