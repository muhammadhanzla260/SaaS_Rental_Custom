'use server';

import { headers } from 'next/headers';
import { z } from 'zod';
import { PASSWORD_MIN } from '@rental/core';
import { acceptPortalInvite, findPortalInvite, inviteOwner, removeOwnerAccess } from '@rental/property/server';
import { invalid, type ActionResult } from '@/lib/result';
import { auth } from '../auth';
import { authUserByEmail } from '../auth-users';
import { ActionError, getSession, requirePermission } from '../context';
import { db } from '../db';
import { appUrl, platformEmail, sendPlatformEmailOrLink } from '../mailer';
import { run } from './run';

/** Emails the invitation. The link is shown to staff only when email could not be sent. */
export async function inviteOwnerAction(slug: string, partyId: string): Promise<ActionResult<{ url: string | null }>> {
  return run<{ url: string | null }>(async () => {
    const ctx = await requirePermission(slug, 'property.manage');
    if (!ctx.tenant.verticals.includes('property')) throw new ActionError('This workspace does not manage property.');
    const invite = await inviteOwner(db, ctx.tenant.id, ctx.actor, z.uuid().parse(partyId));
    const url = appUrl(`/owner-invite/${invite.token}`);
    const mail = platformEmail({
      title: `Your owner account with ${ctx.tenant.name}`,
      lines: [`Hi ${invite.name.split(' ')[0]}, ${ctx.tenant.name} invited you to see your properties, balances, payouts and statements.`, 'The link works once and expires in 7 days.'],
      cta: { label: 'Open my owner account', url },
    });
    const sent = await sendPlatformEmailOrLink({ to: invite.email, subject: `Your owner account with ${ctx.tenant.name}`, ...mail });
    return { ok: true, message: sent.delivered ? `Invitation emailed to ${invite.email}` : 'Email is not set up here. Copy the link and send it to the owner.', data: { url: sent.delivered ? null : url } };
  });
}

export async function removeOwnerAccessAction(slug: string, partyId: string): Promise<ActionResult> {
  return run(async () => {
    const ctx = await requirePermission(slug, 'property.manage');
    await removeOwnerAccess(db, ctx.tenant.id, ctx.actor, z.uuid().parse(partyId));
    return { ok: true, message: 'Access removed' };
  });
}

const GONE = 'This invitation link is no longer valid. Ask for a new one.';

export async function acceptOwnerInviteAction(token: string): Promise<ActionResult<{ href: string }>> {
  return run<{ href: string }>(async () => {
    const session = await getSession();
    if (!session) return { ok: false, error: 'Sign in first.' };
    const slug = await acceptPortalInvite(db, token, session.user.id);
    return slug ? { ok: true, data: { href: `/owner/${slug}` } } : { ok: false, error: GONE };
  });
}

const newAccount = z.object({
  name: z.string().trim().min(2, 'Enter your name.').max(120),
  password: z.string().min(PASSWORD_MIN, `Use at least ${PASSWORD_MIN} characters.`).max(128),
});

/** Same rules as a staff invitation: the link proves the email; a confirmed login is never overwritten. */
export async function createOwnerAccountAction(token: string, input: unknown): Promise<ActionResult<{ href: string }>> {
  return run<{ href: string }>(async () => {
    const parsed = newAccount.safeParse(input);
    if (!parsed.success) return invalid(parsed.error);
    const invite = await findPortalInvite(db, token);
    if (!invite || invite.state !== 'open') return { ok: false, error: GONE };
    const ctx = await auth.$context;
    const existing = await authUserByEmail(invite.email);
    let userId: string;
    if (existing?.emailVerified) return { ok: false, error: `${invite.email} already has a login. Sign in to accept.` };
    if (existing) {
      await ctx.internalAdapter.updatePassword(existing.id, await ctx.password.hash(parsed.data.password));
      await ctx.internalAdapter.deleteUserSessions(existing.id);
      await ctx.internalAdapter.updateUser(existing.id, { name: parsed.data.name, emailVerified: true });
      userId = existing.id;
    } else {
      const res = await auth.api.signUpEmail({ body: { name: parsed.data.name, email: invite.email, password: parsed.data.password } });
      await ctx.internalAdapter.updateUser(res.user.id, { emailVerified: true });
      userId = res.user.id;
    }
    await auth.api.signInEmail({ body: { email: invite.email, password: parsed.data.password }, headers: await headers() });
    const slug = await acceptPortalInvite(db, token, userId);
    return slug ? { ok: true, data: { href: `/owner/${slug}` } } : { ok: false, error: GONE };
  });
}
