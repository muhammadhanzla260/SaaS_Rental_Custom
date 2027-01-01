'use server';

import { revalidatePath } from 'next/cache';
import { headers } from 'next/headers';
import { z } from 'zod';
import { type ActionResult, invalid, isCommonPassword, PASSWORD_MIN } from '@rental/kernel';
import { acceptInvitation, createInvitation, findInvitation, loginByEmail, resendInvitation, revokeInvitation, updateMember } from '@rental/platform';
import { isPropertyRole, PROPERTY_GRANTABLE, PROPERTY_INVITABLE_ROLES, PROPERTY_ROLES } from '@rental/property';
import { auth } from '../auth';
import { ActionError, forgetNoAccess, getSession, requirePermission } from '../context';
import { db } from '../db';
import { sendTeamInviteEmail } from '../invite-mail';
import { run } from './run';

/** The link goes back to the screen only when the email could not be sent (QA QM-TEAM-01): otherwise only the invitee has it. */
type Link = { link: string | null; delivered: boolean };
const refresh = (slug: string) => revalidatePath(`/${slug}/settings/team`);

const inviteForm = z.object({
  email: z.email('Enter a valid email address.'),
  name: z.string().trim().max(120).optional(),
  role: z.enum(PROPERTY_INVITABLE_ROLES, 'Choose a role.'),
});

/** Team members and invitations belong to the workspace; only owners and admins (settings.manage) manage them. */
export async function inviteTeamAction(slug: string, input: unknown): Promise<ActionResult<Link>> {
  return run<Link>(async () => {
    const ctx = await requirePermission(slug, 'settings.manage');
    const parsed = inviteForm.safeParse(input);
    if (!parsed.success) return invalid(parsed.error);
    const d = parsed.data;
    const { token, invitation } = await createInvitation(db, ctx.tenant.id, ctx.actor, { email: d.email, name: d.name || null, role: d.role }, PROPERTY_GRANTABLE);
    const mail = await sendTeamInviteEmail({ email: invitation.email, name: invitation.name, role: d.role, token, orgName: ctx.tenant.name, inviter: ctx.user.name });
    refresh(slug);
    return { ok: true, data: { link: mail.delivered ? null : mail.url, delivered: mail.delivered }, message: mail.delivered ? `Invitation sent to ${invitation.email}.` : 'Invitation created. Copy the link to send it.' };
  });
}

export async function resendTeamInviteAction(slug: string, id: string): Promise<ActionResult<Link>> {
  return run<Link>(async () => {
    const ctx = await requirePermission(slug, 'settings.manage');
    const { token, invitation } = await resendInvitation(db, ctx.tenant.id, ctx.actor, z.uuid().parse(id));
    const role = isPropertyRole(invitation.role) ? invitation.role : 'viewer';
    const mail = await sendTeamInviteEmail({ email: invitation.email, name: invitation.name, role, token, orgName: ctx.tenant.name, inviter: ctx.user.name });
    refresh(slug);
    return { ok: true, data: { link: mail.delivered ? null : mail.url, delivered: mail.delivered }, message: mail.delivered ? 'Invitation sent again. The old link no longer works.' : 'New link created. The old one no longer works.' };
  });
}

export async function revokeTeamInviteAction(slug: string, id: string): Promise<ActionResult> {
  return run(async () => {
    const ctx = await requirePermission(slug, 'settings.manage');
    await revokeInvitation(db, ctx.tenant.id, ctx.actor, z.uuid().parse(id));
    refresh(slug);
    return { ok: true, message: 'Invitation revoked.' };
  });
}

const memberChange = z.object({ role: z.enum(PROPERTY_ROLES).optional(), status: z.enum(['active', 'disabled']).optional() });

/** Role or access. The shared service keeps the last owner and stops you disabling yourself. */
export async function updateTeamMemberAction(slug: string, membershipId: string, input: unknown): Promise<ActionResult> {
  return run(async () => {
    const ctx = await requirePermission(slug, 'settings.manage');
    const parsed = memberChange.safeParse(input);
    if (!parsed.success) return invalid(parsed.error);
    if (!parsed.data.role && !parsed.data.status) throw new ActionError('Nothing to change.');
    await updateMember(db, ctx.tenant.id, ctx.actor, z.uuid().parse(membershipId), parsed.data, PROPERTY_GRANTABLE);
    refresh(slug);
    return { ok: true, message: 'Team member updated.' };
  });
}

// --- accepting an invitation (the /invite/[token] page) ------------------------------------

const GONE = 'This invitation link is no longer valid. Ask for a new one.';

export async function acceptTeamInviteAction(token: string): Promise<ActionResult<{ href: string }>> {
  return run<{ href: string }>(async () => {
    const session = await getSession();
    if (!session) return { ok: false, error: 'Sign in first.' };
    const inv = await acceptInvitation(db, token, { id: session.user.id, email: session.user.email });
    forgetNoAccess(session.user.id);
    return { ok: true, data: { href: `/${inv.tenantSlug}` } };
  });
}

const newAccount = z.object({
  name: z.string().trim().min(2, 'Enter your name.').max(120),
  password: z.string().min(PASSWORD_MIN, `Use at least ${PASSWORD_MIN} characters.`).max(128)
    .refine((p) => /[0-9]|[^A-Za-z0-9]/.test(p) && /[A-Z]/.test(p), 'Add a number or a symbol, and a capital letter.')
    .refine((p) => !isCommonPassword(p), 'This password is too easy to guess. Choose another.'),
  // Same agreement as sign-up (QA DR-PC-04).
  acceptTerms: z.literal(true, { error: 'Please agree to the Terms and Privacy Policy.' }),
});

/** A new teammate sets a name and password. The link proves the email; a confirmed login is never overwritten. */
export async function createTeamAccountAction(token: string, input: unknown): Promise<ActionResult<{ href: string }>> {
  return run<{ href: string }>(async () => {
    const parsed = newAccount.safeParse(input);
    if (!parsed.success) return invalid(parsed.error);
    const inv = await findInvitation(db, token);
    if (!inv || inv.revokedAt || inv.acceptedAt || inv.expiresAt < new Date()) return { ok: false, error: GONE };
    // Checked before any login is made, so a closed workspace leaves no account behind (QA AM-P-02).
    if (inv.tenantStatus === 'closed') return { ok: false, error: 'This workspace has been closed.' };
    const ctx = await auth.$context;
    const existing = await loginByEmail(db, inv.email);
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
    return { ok: true, data: { href: `/${accepted.tenantSlug}` } };
  });
}
