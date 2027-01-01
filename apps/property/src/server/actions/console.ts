'use server';

import { revalidatePath } from 'next/cache';
import { z } from 'zod';
import { invalid, RESERVED_SLUGS, SLUG_RE, type ActionResult } from '@rental/kernel';
import {
  consoleCloseOrg, consoleCreateOrg, consoleEndSupport, consoleResendOwnerInvite, consoleRestoreOrg, consoleSetStatus, consoleStartSupport, consoleUpdateOrg,
  getTenantBySlug, isSlugAvailable,
} from '@rental/platform';
import { COUNTRIES } from '../../lib/countries';
import { forgetNoAccess, getSession, requirePlatformAdmin } from '../context';
import { db } from '../db';
import { sendOwnerAddedEmail, sendOwnerWorkspaceEmail } from '../invite-mail';
import { run } from './run';

/** Platform console actions for property workspaces (platform admins only; every change is audited as platform). */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const NOT_FOUND = { ok: false as const, error: 'Organization not found.' };

const validTimezone = (tz: string) => { try { new Intl.DateTimeFormat('en', { timeZone: tz }); return true; } catch { return false; } };
const fields = {
  name: z.string().trim().min(2, 'Enter the business name.').max(80, 'Keep the name to 80 characters.'),
  slug: z.string().trim().toLowerCase().regex(SLUG_RE, 'Use 3 to 40 lowercase letters, numbers or dashes.').refine((v) => !RESERVED_SLUGS.has(v), 'That address is reserved. Pick another.'),
  timezone: z.string().min(1).max(64).refine(validTimezone, 'Pick a time zone.'),
  plan: z.enum(['starter', 'growth', 'scale'], { error: 'Choose a plan.' }),
};
const createSchema = z.object({
  ...fields,
  country: z.enum(COUNTRIES.map((c) => c.code) as [string, ...string[]], { error: 'Choose the country.' }),
  status: z.enum(['trial', 'active', 'past_due'], { error: 'Choose a status.' }),
  ownerEmail: z.email('Enter the owner’s email.'),
  ownerName: z.string().trim().min(2, 'Enter the owner’s name.').max(80, 'Keep the name to 80 characters.'),
});
const updateSchema = z.object({ ...fields, status: z.enum(['trial', 'active', 'past_due', 'suspended'], { error: 'Choose a status.' }) });

export async function consoleCheckSlugAction(slug: string): Promise<ActionResult<{ available: boolean; reserved?: boolean }>> {
  await requirePlatformAdmin();
  if (!SLUG_RE.test(slug)) return { ok: false, error: 'Use 3 to 40 lowercase letters, numbers or dashes.' };
  if (RESERVED_SLUGS.has(slug)) return { ok: true, data: { available: false, reserved: true } };
  return { ok: true, data: { available: await isSlugAvailable(db, slug) } };
}

type Created = { slug: string; invited: boolean; inviteUrl: string | null; emailed: boolean };

/** Owner already has a confirmed login: added straight away. Otherwise an owner invitation is emailed and the link shown. */
export async function consoleCreateOrgAction(input: unknown): Promise<ActionResult<Created>> {
  const admin = await requirePlatformAdmin();
  return run<Created>(async () => {
    const parsed = createSchema.safeParse(input);
    if (!parsed.success) return invalid(parsed.error);
    const v = parsed.data;
    const c = COUNTRIES.find((x) => x.code === v.country)!;
    const { tenant: t, ownerId, inviteToken } = await consoleCreateOrg(db, admin.user.id, { ...v, currency: c.currency, locale: c.locale, verticals: ['property'] }, admin.ip);
    revalidatePath('/console');
    if (ownerId) {
      forgetNoAccess(ownerId);
      const told = await sendOwnerAddedEmail({ email: v.ownerEmail, name: v.ownerName, slug: t.slug, orgName: t.name });
      return { ok: true, data: { slug: t.slug, invited: false, inviteUrl: null, emailed: told.delivered }, message: `${t.name} created.` };
    }
    const mail = await sendOwnerWorkspaceEmail({ email: v.ownerEmail, name: v.ownerName, token: inviteToken!, orgName: t.name });
    return { ok: true, data: { slug: t.slug, invited: true, inviteUrl: mail.url, emailed: mail.delivered }, message: `${t.name} created.` };
  });
}

/** A new owner link for a workspace nobody has joined yet; the old link stops working. */
export async function consoleResendOwnerInviteAction(tenantId: string): Promise<ActionResult<Created>> {
  const admin = await requirePlatformAdmin();
  return run<Created>(async () => {
    if (!UUID.test(tenantId)) return NOT_FOUND;
    const r = await consoleResendOwnerInvite(db, admin.user.id, tenantId, admin.ip);
    const mail = await sendOwnerWorkspaceEmail({ email: r.email, name: r.name, token: r.token, orgName: r.tenant.name });
    revalidatePath('/console');
    return { ok: true, data: { slug: r.tenant.slug, invited: true, inviteUrl: mail.url, emailed: mail.delivered }, message: 'New owner link made. The old one no longer works.' };
  });
}

export async function consoleUpdateOrgAction(tenantId: string, input: unknown): Promise<ActionResult> {
  const admin = await requirePlatformAdmin();
  return run(async () => {
    if (!UUID.test(tenantId)) return NOT_FOUND;
    const parsed = updateSchema.safeParse(input);
    if (!parsed.success) return invalid(parsed.error);
    await consoleUpdateOrg(db, admin.user.id, tenantId, parsed.data, admin.ip);
    revalidatePath('/console');
    return { ok: true, message: 'Organization saved.' };
  });
}

export async function consoleSetStatusAction(tenantId: string, status: 'suspended' | 'active' | 'trial'): Promise<ActionResult> {
  const admin = await requirePlatformAdmin();
  return run(async () => {
    if (!UUID.test(tenantId)) return NOT_FOUND;
    if (!['suspended', 'active', 'trial'].includes(status)) return { ok: false, error: 'Unknown status.' };
    const t = await consoleSetStatus(db, admin.user.id, tenantId, status, admin.ip);
    revalidatePath('/console');
    return { ok: true, message: status === 'suspended' ? `${t.name} suspended. Its team can look but change nothing.` : `${t.name} reactivated.` };
  });
}

export async function consoleCloseOrgAction(tenantId: string, typedSlug: string): Promise<ActionResult> {
  const admin = await requirePlatformAdmin();
  return run(async () => {
    if (!UUID.test(tenantId)) return NOT_FOUND;
    const t = await consoleCloseOrg(db, admin.user.id, tenantId, typedSlug, admin.ip);
    revalidatePath('/console');
    return { ok: true, message: `${t.name} closed. Its team can no longer open it. Its records are kept and you can restore it.` };
  });
}

export async function consoleRestoreOrgAction(tenantId: string): Promise<ActionResult> {
  const admin = await requirePlatformAdmin();
  return run(async () => {
    if (!UUID.test(tenantId)) return NOT_FOUND;
    const t = await consoleRestoreOrg(db, admin.user.id, tenantId, admin.ip);
    revalidatePath('/console');
    return { ok: true, message: `${t.name} restored.` };
  });
}

/** Open a workspace for support. 'view' is read-only; 'fix' works as a workspace Admin and every change is audited as platform support. */
export async function consoleStartSupportAction(tenantSlug: string, reason: string, mode: 'view' | 'fix'): Promise<ActionResult<{ href: string }>> {
  const admin = await requirePlatformAdmin();
  return run<{ href: string }>(async () => {
    const tenant = await getTenantBySlug(db, tenantSlug);
    if (!tenant || tenant.status === 'closed') return { ok: false, error: 'Organization not found.' };
    // Fix mode is a live write session: it needs a real reason (QA DR-PC-06).
    if (mode === 'fix' && reason.trim().length < 10) return { ok: false, error: 'To open for fixing, say what you will fix (at least 10 characters).' };
    await consoleStartSupport(db, admin.user.id, tenant.id, admin.sessionToken, reason, mode === 'fix' ? 'fix' : 'view');
    return { ok: true, data: { href: `/${tenant.slug}` } };
  });
}

export async function consoleEndSupportAction(): Promise<ActionResult<{ href: string }>> {
  const session = await getSession();
  if (!session) return { ok: true, data: { href: '/sign-in' } };
  return run<{ href: string }>(async () => {
    await consoleEndSupport(db, session.user.id, session.session.token);
    return { ok: true, data: { href: '/console' } };
  });
}
