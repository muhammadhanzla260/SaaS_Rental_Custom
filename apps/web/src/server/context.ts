import 'server-only';
import { clientAddress, clientIpOf } from '@rental/edge';
import { headers } from 'next/headers';
import { notFound, redirect } from 'next/navigation';
import { cache } from 'react';
import { can, FIELD_ROLES, parsePreferences, SETTINGS_ROLES, type Permission } from '@rental/core';
import { LOCATION_SCOPED_ROLES } from '@rental/kernel';
import { activeImpersonation, type Actor, isPlatformAdmin, memberLocationIds, resolveTenantMembership } from '@rental/platform';
import type { Role } from '@rental/kernel';
import { auth } from './auth';
import { db } from './db';
import { sessionKeyOf } from './activity';
import { setRequestLocations, setRequestWho } from './scope';

export const getSession = cache(async () => auth.api.getSession({ headers: await headers() }));

export async function requireUser(next?: string) {
  const session = await getSession();
  if (!session) redirect(next ? `/sign-in?next=${encodeURIComponent(next)}` : '/sign-in');
  return session.user;
}

export const getIsPlatformAdmin = cache(async () => {
  const session = await getSession();
  return session ? isPlatformAdmin(db, session.user.id) : false;
});

/**
 * Who is acting inside an organization. 404s for anyone who is neither a
 * member nor the platform owner in an open support session (the existence
 * of another org's data is never revealed).
 */
/**
 * "This person has no workspace at this address", remembered for 30 s per person and address, so
 * someone requesting made-up workspace addresses with a valid session costs no database work after the
 * first time (QA AC-04). Per person, so it never reveals whether a workspace exists.
 */
const NO_ACCESS_MS = 30_000;
const noAccess = new Map<string, number>();
function rememberNoAccess(key: string) {
  if (noAccess.size > 5000) for (const k of [...noAccess.keys()].slice(0, 1000)) noAccess.delete(k);
  noAccess.set(key, Date.now() + NO_ACCESS_MS);
}

/** After someone creates or joins a workspace: forget their misses so the new address opens at once. */
export function forgetNoAccess(userId: string) {
  for (const k of noAccess.keys()) if (k.startsWith(`${userId}:`)) noAccess.delete(k);
}

export const getTenantContext = cache(async (slug: string) => {
  const session = await getSession();
  if (!session) redirect(`/sign-in?next=${encodeURIComponent(`/${slug}`)}`);
  const user = session.user;
  const nkey = `${user.id}:${slug}`;
  const until = noAccess.get(nkey);
  if (until && until > Date.now()) notFound();
  const resolved = await resolveTenantMembership(db, slug, user.id);
  if (!resolved) {
    rememberNoAccess(nkey);
    notFound();
  }
  const { tenant } = resolved;

  let membership = resolved.membership;
  let impersonation: { id: string; reason: string; startedAt: Date } | null = null;
  if (!membership) {
    impersonation = await activeImpersonation(db, user.id, session.session.token, tenant.id);
    if (!impersonation) notFound();
  }

  // Who is acting where, for the platform activity log (run() writes it after the action).
  setRequestWho({ tenantId: tenant.id, userId: user.id, sessionKey: sessionKeyOf(session.session.token) ?? '', support: !!impersonation });

  const role: Role = membership ? (membership.role as Role) : 'viewer';
  // A Manager or Sales member limited to some locations sees only those (row-level security does it).
  // Coach and crew are limited by their assignments instead.
  if (membership && LOCATION_SCOPED_ROLES.includes(role) && !FIELD_ROLES.includes(role)) {
    setRequestLocations(await memberLocationIds(db, tenant.id, membership));
  }
  const extra = membership?.permissions ?? [];
  const suspended = tenant.status === 'suspended';
  const readOnly = suspended || !!impersonation;
  return {
    user,
    sessionToken: session.session.token,
    tenant,
    membership,
    role,
    prefs: parsePreferences(tenant.settings),
    /** Permission check that respects extra grants. Read-only modes still allow reading. */
    can: (p: Permission) => !readOnly && can(role, p, extra),
    canManageSettings: !readOnly && SETTINGS_ROLES.includes(role),
    readOnly,
    suspended,
    impersonation,
  };
});

export type TenantContext = Awaited<ReturnType<typeof getTenantContext>>;

export async function clientIp(): Promise<string | null> {
  // Same trust rule as the proxy (only the hop our own proxy appended: QA JG-05), and a real address,
  // because it is stored in audit rows (an inet column).
  return clientIpOf(await headers());
}

/** The rate-limit key for this request's client (IPv6 grouped by /64). */
export async function clientKey(): Promise<string> {
  const h = await headers();
  return h.get('x-rh-client-ip') ? clientAddress(h, { header: 'x-rh-client-ip' }) : clientAddress(h);
}

export class ActionError extends Error {}

/** The one mutation gate: suspended orgs and support sessions are read-only. */
export function assertWritable(ctx: TenantContext) {
  if (ctx.impersonation) throw new ActionError('Support sessions are read-only. Nothing was changed.');
  if (ctx.suspended) throw new ActionError('This workspace is suspended, so it is read-only. Contact support to reactivate it.');
}

async function actorFor(ctx: TenantContext): Promise<Actor & { role: Role }> {
  return { type: 'user', userId: ctx.user.id, ip: await clientIp(), role: ctx.role };
}

/** For server actions that need a permission (extra grants count). */
export async function requirePermission(slug: string, permission: Permission) {
  const ctx = await getTenantContext(slug);
  assertWritable(ctx);
  if (!can(ctx.role, permission, ctx.membership?.permissions ?? [])) throw new ActionError('Your role cannot do this. Ask an admin.');
  return { ...ctx, actor: await actorFor(ctx) };
}

/** For read-only server actions (search, availability): support sessions may read too. */
export async function requireView(slug: string, permission: Permission = 'orders.view') {
  const ctx = await getTenantContext(slug);
  if (!ctx.impersonation && !can(ctx.role, permission, ctx.membership?.permissions ?? [])) throw new ActionError('Your role cannot see this.');
  return ctx;
}

/** For server actions that change settings: owner or admin. */
export function requireSettingsAccess(slug: string) {
  return requirePermission(slug, 'settings.manage');
}

/** For server actions that need one of these roles (owner and admin always pass). */
export async function requireRole(slug: string, roles: readonly Role[]) {
  const ctx = await getTenantContext(slug);
  assertWritable(ctx);
  if (!['owner', 'admin', ...roles].includes(ctx.role)) throw new ActionError('Your role cannot do this. Ask an admin.');
  return { ...ctx, actor: await actorFor(ctx) };
}

/** Platform console pages and actions. Everyone else gets a 404. */
export async function requirePlatformAdmin() {
  const session = await getSession();
  if (!session) redirect('/sign-in?next=/console');
  if (!(await isPlatformAdmin(db, session.user.id))) notFound();
  return { user: session.user, sessionToken: session.session.token, ip: await clientIp() };
}

export const CAN_SELL: readonly Role[] = ['manager', 'sales'];
export const CAN_EDIT_CATALOG: readonly Role[] = ['manager'];
