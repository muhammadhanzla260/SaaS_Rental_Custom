'use server';
import { headers } from 'next/headers';
import { z } from 'zod';
import { PASSWORD_MIN } from '@rental/kernel';
import { acceptInvitation, findInvitation } from '@rental/platform';
import { invalid, type ActionResult } from '@/lib/result';
import { auth } from '../auth';
import { authUserByEmail } from '../auth-users';
import { forgetNoAccess, getSession } from '../context';
import { db } from '../db';
import { run } from './run';

/** Owners and admins of a workspace that is not set up yet go to onboarding; everyone else to Home. */
const landingAfterAccept = (inv: { tenantSlug: string; role: string }, onboarded: boolean) =>
  !onboarded && (inv.role === 'owner' || inv.role === 'admin') ? `/onboarding/${inv.tenantSlug}` : `/${inv.tenantSlug}`;

async function onboarded(slug: string) {
  const { getTenantBySlug } = await import('@rental/platform');
  const t = await getTenantBySlug(db, slug);
  return !!t?.onboardedAt;
}

export async function acceptInviteAction(token: string): Promise<ActionResult<{ href: string }>> {
  const session = await getSession();
  if (!session) return { ok: false, error: 'Sign in first.' };
  return run<{ href: string }>(async () => {
    const inv = await acceptInvitation(db, token, { id: session.user.id, email: session.user.email });
    forgetNoAccess(session.user.id);
    return { ok: true, data: { href: landingAfterAccept(inv, await onboarded(inv.tenantSlug)) } };
  });
}

const newAccount = z.object({
  name: z.string().trim().min(2, 'Enter your name.').max(120),
  password: z.string().min(PASSWORD_MIN, `Use at least ${PASSWORD_MIN} characters.`).max(128),
});

/** A new teammate sets a name and password; the login uses the invited email, then the invitation is accepted. */
export async function createAccountAndAcceptAction(token: string, input: unknown): Promise<ActionResult<{ href: string }>> {
  return run<{ href: string }>(async () => {
    const parsed = newAccount.safeParse(input);
    if (!parsed.success) return invalid(parsed.error);
    const inv = await findInvitation(db, token);
    if (!inv || inv.revokedAt || inv.acceptedAt || inv.expiresAt < new Date()) return { ok: false, error: 'This invitation link is no longer valid. Ask for a new one.' };
    // The invitation link proves the email is theirs, so the login starts confirmed. A login for this email
    // that was never confirmed (possibly registered by someone else first) gets this password instead (QA JG-02).
    const ctx = await auth.$context;
    const existing = await authUserByEmail(inv.email);
    let userId: string;
    if (existing?.emailVerified) return { ok: false, error: `${inv.email} already has a login. Sign in to accept.` };
    if (existing) {
      await ctx.internalAdapter.updatePassword(existing.id, await ctx.password.hash(parsed.data.password));
      await ctx.internalAdapter.deleteUserSessions(existing.id);
      await ctx.internalAdapter.updateUser(existing.id, { name: parsed.data.name, emailVerified: true });
      userId = existing.id;
    } else {
      const res = await auth.api.signUpEmail({ body: { name: parsed.data.name, email: inv.email, password: parsed.data.password } });
      await ctx.internalAdapter.updateUser(res.user.id, { emailVerified: true });
      userId = res.user.id;
    }
    await auth.api.signInEmail({ body: { email: inv.email, password: parsed.data.password }, headers: await headers() });
    const accepted = await acceptInvitation(db, token, { id: userId, email: inv.email });
    forgetNoAccess(userId);
    return { ok: true, data: { href: landingAfterAccept(accepted, await onboarded(accepted.tenantSlug)) } };
  });
}
