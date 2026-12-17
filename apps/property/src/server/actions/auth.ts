'use server';
import { headers } from 'next/headers';
import { z } from 'zod';
import { PASSWORD_MIN, RESERVED_SLUGS, SLUG_RE } from '@rental/kernel';
import { insertWorkspace, isSlugAvailable, OrgError } from '@rental/platform';
import type { AuthActionResult } from '@rental/auth/ui';
import { signup } from '../auth';
import { clientIp, clientKey, forgetNoAccess, getSession } from '../context';
import { db } from '../db';
import { landingFor } from '../landing';
import { SIGNUP_COUNTRIES } from '../../lib/countries';

const fieldErrors = (e: z.ZodError) => Object.fromEntries(e.issues.map((i) => [i.path.join('.'), i.message]));
const invalid = (e: z.ZodError) => ({ ok: false as const, error: 'Some fields need attention.', fieldErrors: fieldErrors(e) });

const startSchema = z.object({
  email: z.email('Enter a valid email, like you@company.com.').transform((e) => e.trim().toLowerCase()),
  password: z.string().min(PASSWORD_MIN, `Use at least ${PASSWORD_MIN} characters.`).max(128, 'Use at most 128 characters.'),
  acceptTerms: z.literal(true, { error: 'Please agree to the Terms and Privacy Policy.' }),
  website: z.string().max(200).optional(),
});

/** Sign-up screen 1: the shared login steps (@rental/auth/signup). */
export async function registerStartAction(input: unknown): Promise<AuthActionResult<{ href: string }>> {
  const parsed = startSchema.safeParse(input);
  if (!parsed.success) return invalid(parsed.error);
  const v = parsed.data;
  const next = `/verify-email?email=${encodeURIComponent(v.email)}`;
  if (v.website) return { ok: true, data: { href: next } };
  const r = await signup.start({ email: v.email, password: v.password }, { headers: await headers(), clientKey: await clientKey() });
  return r.ok ? { ok: true, data: { href: next } } : r;
}

export async function resendCodeAction(email: string): Promise<AuthActionResult> {
  const e = z.email().safeParse(email.trim().toLowerCase());
  if (!e.success) return { ok: false, error: 'Enter a valid email.' };
  await signup.resendCode(e.data);
  return { ok: true };
}

export async function landingAction(next?: string | null): Promise<string> {
  const session = await getSession();
  if (!session) return '/sign-in';
  return landingFor(session.user.id, next);
}

const workspaceSchema = z.object({
  name: z.string().trim().min(2, 'Enter your business name.').max(80),
  // The same rule as the proxy: a reserved word (terms, owner, sign…) would open a page of the app, not the workspace.
  slug: z.string().trim().toLowerCase().regex(SLUG_RE, 'Use 3 to 40 lowercase letters, numbers or dashes.').refine((s) => !RESERVED_SLUGS.has(s), 'This address is reserved. Pick another one.'),
  country: z.enum(SIGNUP_COUNTRIES.map((c) => c.code) as [string, ...string[]], { error: 'Rent Hatch Property is open to businesses in the United States for now.' }),
  timezone: z.string().min(1).max(64).refine((tz) => { try { new Intl.DateTimeFormat('en', { timeZone: tz }); return true; } catch { return false; } }, 'Unknown time zone.'),
});

/** Sign-up screen 3: the workspace, owned by the signed-in person. */
export async function createWorkspaceAction(input: unknown): Promise<AuthActionResult<{ href: string }>> {
  const session = await getSession();
  if (!session?.user.emailVerified) return { ok: false, error: 'Sign in first.' };
  const parsed = workspaceSchema.safeParse(input);
  if (!parsed.success) return invalid(parsed.error);
  const v = parsed.data;
  if (!(await isSlugAvailable(db, v.slug))) return { ok: false, error: 'That workspace URL is already taken.', fieldErrors: { slug: 'That workspace URL is already taken.' } };
  const c = SIGNUP_COUNTRIES.find((x) => x.code === v.country)!;
  try {
    const t = await insertWorkspace(db, { userId: session.user.id, ip: await clientIp() }, {
      slug: v.slug, name: v.name, country: c.code, timezone: v.timezone, currency: c.currency, locale: c.locale, settings: {}, verticals: ['property'],
    });
    forgetNoAccess(session.user.id);
    return { ok: true, data: { href: `/${t.slug}` } };
  } catch (e) {
    if (e instanceof OrgError) return { ok: false, error: e.message, fieldErrors: { slug: e.message } };
    throw e;
  }
}
