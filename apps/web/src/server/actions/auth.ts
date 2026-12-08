'use server';
import { startCarRental } from '@rental/cars/server';
import { headers } from 'next/headers';
import { z } from 'zod';
import { locationSchema, normalizePhone, SIGNUP_COUNTRIES, slugify, slugSchema } from '@rental/core';
import { PASSWORD_MIN } from '@rental/kernel';
import { createLocation, createWorkspace, freeSlugFor, isSlugAvailable, setWorkspacePhone } from '@rental/db';
import { OrgError, THROTTLE, throttleHit } from '@rental/platform';
import { invalid, type ActionResult } from '@/lib/result';
import { carsEnabled } from '@/lib/features';
import { auth } from '../auth';
import { authUserByEmail } from '../auth-users';
import { clientIp, clientKey, forgetNoAccess, getSession } from '../context';
import { db } from '../db';
import { landingFor } from '../landing';
import { platformEmail, sendPlatformEmail } from '../mailer';
import { run } from './run';

const CHOOSE_RENT = 'Choose what you rent out to continue.';
const appUrl = () => (process.env.BETTER_AUTH_URL ?? process.env.APP_URL ?? '').replace(/\/$/, '');

/** What the business rents out. Required: it decides which app the workspace becomes, so it is never guessed. */
const RENTS = z.enum(['events', 'cars'], { error: CHOOSE_RENT }).optional()
  .transform((r) => (carsEnabled() ? r : 'events'))
  .refine((r) => r !== undefined, { error: CHOOSE_RENT });

const startSchema = z.object({
  email: z.email('Enter a valid email, like you@company.com.').transform((e) => e.trim().toLowerCase()),
  password: z.string().min(PASSWORD_MIN, `Use at least ${PASSWORD_MIN} characters.`).max(128, 'Use at most 128 characters.'),
  acceptTerms: z.literal(true, { error: 'Please agree to the Terms and Privacy Policy.' }),
  rents: RENTS,
  /** Hidden field people never see; bots fill it. */
  website: z.string().max(200).optional(),
});

/**
 * Sign-up screen 1 (email + password). Always ends on "check your email" with the same answer, so the
 * screen never tells a stranger whether an email has an account (QA JG-12):
 *   - new email: the login is created (unverified) and a 6-digit code is mailed
 *   - an unverified login already exists (someone may have registered this address first): its password is
 *     replaced with this one and a new code is mailed, so only the mailbox owner can ever use it (QA JG-02)
 *   - a verified login exists: we mail "you already have an account" with a sign-in link instead (DR-05)
 * Sign-ups are limited per address, and codes per mailbox (QA AC-02).
 */
export async function registerStartAction(input: unknown): Promise<ActionResult<{ href: string }>> {
  return run<{ href: string }>(async () => {
    const parsed = startSchema.safeParse(input);
    if (!parsed.success) return invalid(parsed.error);
    const v = parsed.data;
    const next = `/verify-email?email=${encodeURIComponent(v.email)}&rents=${v.rents}`;
    if (v.website) return { ok: true, data: { href: next } }; // a bot: looks the same, does nothing

    const wait = await throttleHit(db, `signup:${await clientKey()}`, THROTTLE.signupAddress);
    if (wait) return { ok: false, error: `Too many new accounts from this network. Try again in ${Math.ceil(wait / 60)} minutes.` };

    const existing = await authUserByEmail(v.email);
    if (!existing) {
      try {
        await auth.api.signUpEmail({ body: { name: v.email.split('@')[0]!.slice(0, 60), email: v.email, password: v.password }, headers: await headers() });
      } catch (e) {
        const msg = String((e as { body?: { message?: string } }).body?.message ?? (e as Error).message ?? '');
        if (/password/i.test(msg)) return { ok: false, error: msg, fieldErrors: { password: msg } };
        if (!/exist/i.test(msg)) throw e; // a parallel sign-up of the same email: same answer as below
      }
    } else if (!existing.emailVerified) {
      const ctx = await auth.$context;
      await ctx.internalAdapter.updatePassword(existing.id, await ctx.password.hash(v.password));
      await ctx.internalAdapter.deleteUserSessions(existing.id);
      await auth.api.sendVerificationOTP({ body: { email: v.email, type: 'email-verification' } });
    } else if ((await throttleHit(db, `mail:${v.email}`, THROTTLE.mailRecipient)) === 0) {
      const mail = platformEmail({
        title: 'You already have an account',
        lines: [`Someone tried to create a new Rent Hatch account with ${v.email}, which already has one.`, 'Sign in instead. If you forgot your password, use "Forgot password" on the sign-in page. If it was not you, ignore this email.'],
        cta: { label: 'Sign in', url: `${appUrl()}/sign-in?email=${encodeURIComponent(v.email)}` },
      });
      await sendPlatformEmail({ to: v.email, subject: 'You already have a Rent Hatch account', ...mail });
    }
    return { ok: true, data: { href: next } };
  });
}

/** Sign-up screen 2: mail the code again (the button unlocks after 30 seconds). */
export async function resendCodeAction(email: string): Promise<ActionResult> {
  return run(async () => {
    const e = z.email().safeParse(email.trim().toLowerCase());
    if (!e.success) return { ok: false, error: 'Enter a valid email.' };
    const u = await authUserByEmail(e.data);
    // Same answer whether or not the account exists, or is already confirmed.
    if (u && !u.emailVerified) await auth.api.sendVerificationOTP({ body: { email: e.data, type: 'email-verification' } }).catch(() => {});
    return { ok: true };
  });
}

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
      if (!phone) return { ok: false, error: 'Check the phone number.', fieldErrors: { phone: 'Enter a phone number, like +971 50 123 4567.' } };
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
