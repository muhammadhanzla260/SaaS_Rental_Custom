'use server';
import { startCarRental } from '@rental/cars/server';
import { headers } from 'next/headers';
import { z } from 'zod';
import { locationSchema, SIGNUP_COUNTRIES, slugify, slugSchema } from '@rental/core';
import { type ActionResult, invalid, normalizePhone, PASSWORD_MIN } from '@rental/kernel';
import { createLocation, createWorkspace, setWorkspacePhone } from '@rental/db';
import { freeSlugFor, isSlugAvailable, OrgError, THROTTLE, throttleHit } from '@rental/platform';
import { carsEnabled } from '@/lib/features';
import { auth, signup } from '../auth';
import { authUserByEmail } from '../auth-users';
import { clientIp, clientKey, forgetNoAccess, getSession } from '../context';
import { db } from '../db';
import { landingFor } from '../landing';
import { platformEmail, sendPlatformEmail } from '@rental/messaging/platform-mail';
import { run } from './run';

const CHOOSE_RENT = 'Choose what you rent out to continue.';
const appUrl = () => (process.env.BETTER_AUTH_URL ?? process.env.APP_URL ?? '').replace(/\/$/, '');

/** What the business rents out. Required: it decides which app the workspace becomes, so it is never guessed. */
const RENTS = z.enum(['events', 'cars'], { error: CHOOSE_RENT }).optional()
  // With car rental switched off there is only one kind, so the screens do not ask; a sent "cars" is still refused.
  .transform((r) => r ?? (carsEnabled() ? undefined : ('events' as const)))
  .refine((r) => r !== undefined, { error: CHOOSE_RENT })
  .refine((r) => r !== 'cars' || carsEnabled(), { error: 'Car rental is not open for sign-up yet.' });

const startSchema = z.object({
  email: z.email('Enter a valid email, like you@company.com.').transform((e) => e.trim().toLowerCase()),
  password: z.string().min(PASSWORD_MIN, `Use at least ${PASSWORD_MIN} characters.`).max(128, 'Use at most 128 characters.'),
  acceptTerms: z.literal(true, { error: 'Please agree to the Terms and Privacy Policy.' }),
  /** What the business rents out (the shared form calls it its choice). */
  choice: RENTS,
  /** Hidden field people never see; bots fill it. */
  website: z.string().max(200).optional(),
});

/**
 * Sign-up screen 1 (email + password): the login steps are shared (@rental/auth/signup); this app adds what
 * the business rents out, carried to the code screen. Always ends on "check your email" with the same answer.
 */
export async function registerStartAction(input: unknown): Promise<ActionResult<{ href: string }>> {
  return run<{ href: string }>(async () => {
    const parsed = startSchema.safeParse(input);
    if (!parsed.success) return invalid(parsed.error);
    const v = parsed.data;
    const next = `/verify-email?email=${encodeURIComponent(v.email)}&vertical=${v.choice}`;
    if (v.website) return { ok: true, data: { href: next } }; // a bot: looks the same, does nothing
    const r = await signup.start({ email: v.email, password: v.password }, { headers: await headers(), clientKey: await clientKey() });
    return r.ok ? { ok: true, data: { href: next } } : r;
  });
}

/** Sign-up screen 2: mail the code again (the button unlocks after 30 seconds). */
export async function resendCodeAction(email: string): Promise<ActionResult> {
  return run(async () => {
    const e = z.email().safeParse(email.trim().toLowerCase());
    if (!e.success) return { ok: false, error: 'Enter a valid email.' };
    await signup.resendCode(e.data);
    return { ok: true };
  });
}

const PHONE_EXAMPLE: Record<string, string> = { AE: '+971 50 123 4567', QA: '+974 3312 3456', OM: '+968 9123 4567', GB: '+44 20 7946 0000', CA: '+1 416 555 0100' };

/** The first branch of a new car business (the owner adds the street later in Settings › Locations). */
const MAIN_CITY: Record<string, { name: string; code: string; tz: string }> = {
  AE: { name: 'Dubai', code: 'DXB', tz: 'Asia/Dubai' },
  QA: { name: 'Doha', code: 'DOH', tz: 'Asia/Qatar' },
  OM: { name: 'Muscat', code: 'MCT', tz: 'Asia/Muscat' },
};

const businessSchema = z.object({
  businessName: z.string().trim().min(2, 'Enter your business name.').max(120),
  ownerName: z.string().trim().min(2, 'Enter your name.').max(120),
  phone: z.string().trim().max(40).optional(),
  country: z.enum(SIGNUP_COUNTRIES.map((c) => c.code) as [string, ...string[]]),
  slug: z.union([slugSchema, z.literal('')]).optional(),
  rents: RENTS,
  deviceTimezone: z.string().max(64).optional(),
  /** US car businesses: the city of the first branch (the Gulf countries use their main city). */
  city: z.string().trim().max(80).optional(),
});

/**
 * Sign-up screen 3 ("Your business"), and "Create another workspace" for a signed-in person. The address
 * is made from the business name unless changed (DR-02); a car business starts with its country's setup.
 */
export async function registerBusinessAction(input: unknown): Promise<ActionResult<{ href: string }>> {
  return run<{ href: string }>(async () => {
    const session = await getSession();
    if (!session) return { ok: false, error: 'Your session ended. Sign in to continue.' };
    if (!session.user.emailVerified) return { ok: false, error: 'Confirm your email with the code we sent first.' };
    const parsed = businessSchema.safeParse(input);
    if (!parsed.success) return invalid(parsed.error);
    const v = parsed.data;
    if (v.rents === 'cars' && v.country === 'US' && (!v.city || v.city.length < 2)) return { ok: false, error: 'Enter the city of your first branch.', fieldErrors: { city: 'Enter the city, like Los Angeles.' } };
    let phone: string | null = null;
    if (v.phone) {
      phone = normalizePhone(v.phone, v.country);
      if (!phone) return { ok: false, error: 'Check the phone number.', fieldErrors: { phone: `Enter a phone number, like ${PHONE_EXAMPLE[v.country] ?? '+1 512 555 0100'}.` } };
    }
    let slug: string;
    if (v.slug) {
      if (!(await isSlugAvailable(db, v.slug))) return { ok: false, error: 'That web address is taken.', fieldErrors: { slug: 'Taken. Try another, or leave it to us.' } };
      slug = v.slug;
    } else {
      slug = await freeSlugFor(db, slugify(v.businessName) || 'rental');
    }
    const ip = await clientIp();
    const actor = { type: 'user' as const, userId: session.user.id, role: 'owner', ip };
    try {
      if (session.user.name !== v.ownerName) await auth.api.updateUser({ body: { name: v.ownerName }, headers: await headers() });
      const t = await createWorkspace(db, { userId: session.user.id, ip }, { name: v.businessName, slug, country: v.country, deviceTimezone: v.deviceTimezone });
      if (phone) await setWorkspacePhone(db, t.id, actor, phone);
      if (v.rents === 'cars') {
        await startCarRental(db, t.id, actor);
        // A car business can take a booking straight away: one pick-up branch in its main city (DR-21).
        const usCity = v.country === 'US' && v.city && v.city.length >= 2
          ? { name: v.city, code: (v.city.replace(/[^A-Za-z]/g, '').slice(0, 3).toUpperCase() || 'HQ').padEnd(2, 'X'), tz: v.deviceTimezone?.startsWith('America/') || v.deviceTimezone?.startsWith('Pacific/Honolulu') ? v.deviceTimezone : 'America/New_York' }
          : null;
        const city = MAIN_CITY[v.country] ?? usCity;
        if (city) {
          await createLocation(db, t.id, actor, locationSchema.parse({
            name: 'Main branch', code: city.code, timezone: city.tz, phone: phone ?? '', isPrimary: true,
            address: { line1: city.name, city: city.name, country: v.country },
          }), 0);
        }
      }
      forgetNoAccess(session.user.id);
      return { ok: true, data: { href: `/onboarding/${t.slug}` } };
    } catch (e) {
      if (e instanceof OrgError) return { ok: false, error: e.message, fieldErrors: { slug: e.message } };
      throw e;
    }
  });
}

/** After a password or link sign-in on the client: where to go next. */
export async function landingAction(next?: string | null): Promise<string> {
  const session = await getSession();
  if (!session) return '/sign-in';
  return landingFor(session.user.id, next);
}
