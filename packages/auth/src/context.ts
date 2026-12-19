import 'server-only';
/**
 * Who is signed in and who is acting inside a workspace, the same in every app (plan task S2-02).
 * Each app gives its own auth instance, database, permission check and extras; the rules here
 * (404 for strangers, read-only support sessions and suspended workspaces, platform admins) are shared.
 */
import { clientAddress, clientIpOf } from '@rental/edge';
import type { Role } from '@rental/kernel';
import { activeImpersonation, type Actor, isPlatformAdmin, type Membership, resolveTenantMembership, type Tenant } from '@rental/platform';
import type { AnyDb } from '@rental/platform-db';
import { headers } from 'next/headers';
import { notFound, redirect } from 'next/navigation';
import { cache } from 'react';

type BaseSession = { user: { id: string }; session: { token: string } };

export type BaseTenantContext<S extends BaseSession, P extends string> = {
  user: S['user'];
  sessionToken: string;
  tenant: Tenant;
  membership: Membership | null;
  role: Role;
  /** Permission check that respects extra grants. Read-only modes still allow reading. */
  can: (p: P) => boolean;
  canManageSettings: boolean;
  readOnly: boolean;
  suspended: boolean;
  /** A platform admin's support session: 'view' is read-only, 'fix' works like a workspace Admin. */
  impersonation: { id: string; reason: string; startedAt: Date; mode: 'view' | 'fix' } | null;
};

export class ActionError extends Error {}

/**
 * "This person has no workspace at this address", remembered for 30 s per person and address, so
 * someone requesting made-up workspace addresses with a valid session costs no database work after the
 * first time (QA AC-04). Per person, so it never reveals whether a workspace exists.
 */
const NO_ACCESS_MS = 30_000;

/** The signed-in session an app's auth instance returns. */
type SessionOf<A extends AuthLike> = NonNullable<Awaited<ReturnType<A['api']['getSession']>>> & BaseSession;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AuthLike = { api: { getSession: (input: any) => Promise<any> } };

export function createAppContext<A extends AuthLike, P extends string, X extends object = object>(opts: {
  auth: A;
  db: AnyDb;
  /** The app's permission check: role, permission, extra grants. */
  can: (role: Role, permission: P, extra: string[]) => boolean;
  /** Roles that manage settings. */
  settingsRoles: readonly Role[];
  /** The permission read-only actions check by default, and the one for settings changes. */
  viewPermission: P;
  settingsPermission: P;
  /** The app's own additions to the workspace context (runs once per request and workspace). */
  extend?: (base: BaseTenantContext<SessionOf<A>, P>, session: SessionOf<A>) => Promise<X> | X;
}) {
  type S = SessionOf<A>;
  const { auth, db } = opts;
  const noAccess = new Map<string, number>();
  const rememberNoAccess = (key: string) => {
    if (noAccess.size > 5000) for (const k of [...noAccess.keys()].slice(0, 1000)) noAccess.delete(k);
    noAccess.set(key, Date.now() + NO_ACCESS_MS);
  };

  const getSession = cache(async (): Promise<S | null> => auth.api.getSession({ headers: await headers() }));

  async function requireUser(next?: string) {
    const session = await getSession();
    if (!session) redirect(next ? `/sign-in?next=${encodeURIComponent(next)}` : '/sign-in');
    return session.user;
  }

  const getIsPlatformAdmin = cache(async () => {
    const session = await getSession();
    return session ? isPlatformAdmin(db, session.user.id) : false;
  });

  /** After someone creates or joins a workspace: forget their misses so the new address opens at once. */
  function forgetNoAccess(userId: string) {
    for (const k of noAccess.keys()) if (k.startsWith(`${userId}:`)) noAccess.delete(k);
  }

  /**
   * Who is acting inside a workspace. 404s for anyone who is neither a member nor a platform admin in an
   * open support session (the existence of another workspace is never revealed).
   */
  const getTenantContext = cache(async (slug: string): Promise<BaseTenantContext<S, P> & X> => {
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
    const { tenant, membership } = resolved;
    let impersonation: { id: string; reason: string; startedAt: Date; mode: 'view' | 'fix' } | null = null;
    if (!membership) {
      impersonation = await activeImpersonation(db, user.id, session.session.token, tenant.id);
      if (!impersonation) notFound();
    }
    // A fix-mode support session works like a workspace Admin; a view session is a read-only viewer.
    const role: Role = membership ? (membership.role as Role) : impersonation?.mode === 'fix' ? 'admin' : 'viewer';
    const extra = membership?.permissions ?? [];
    const suspended = tenant.status === 'suspended';
    const readOnly = suspended || impersonation?.mode === 'view';
    const base: BaseTenantContext<S, P> = {
      user,
      sessionToken: session.session.token,
      tenant,
      membership: membership ?? null,
      role,
      can: (p: P) => !readOnly && opts.can(role, p, extra),
      canManageSettings: !readOnly && opts.settingsRoles.includes(role),
      readOnly,
      suspended,
      impersonation,
    };
    const more = opts.extend ? await opts.extend(base, session) : ({} as X);
    return { ...base, ...more };
  });

  type Ctx = BaseTenantContext<S, P> & X;

  async function clientIp(): Promise<string | null> {
    // Same trust rule as the proxy (only the hop our own proxy appended: QA JG-05), and a real address,
    // because it is stored in audit rows (an inet column).
    return clientIpOf(await headers());
  }

  /** The rate-limit key for this request's client (IPv6 grouped by /64). */
  async function clientKey(): Promise<string> {
    const h = await headers();
    return h.get('x-rh-client-ip') ? clientAddress(h, { header: 'x-rh-client-ip' }) : clientAddress(h);
  }

  /** The one mutation gate: suspended workspaces and view-only support sessions are read-only. */
  function assertWritable(ctx: Ctx) {
    if (ctx.impersonation?.mode === 'view') throw new ActionError('Support sessions are read-only. Nothing was changed.');
    if (ctx.suspended) throw new ActionError('This workspace is suspended, so it is read-only. Contact support to reactivate it.');
  }

  async function actorFor(ctx: Ctx): Promise<Actor & { role: Role }> {
    // Changes made in a fix-mode support session are logged as platform support, so the client can see who did them.
    return { type: ctx.impersonation ? 'platform' : 'user', userId: ctx.user.id, ip: await clientIp(), role: ctx.role };
  }

  /** For server actions that need a permission (extra grants count). */
  async function requirePermission(slug: string, permission: P) {
    const ctx = await getTenantContext(slug);
    assertWritable(ctx);
    if (!opts.can(ctx.role, permission, ctx.membership?.permissions ?? [])) throw new ActionError('Your role cannot do this. Ask an admin.');
    return { ...ctx, actor: await actorFor(ctx) };
  }

  /** For read-only server actions (search, availability): support sessions may read too. */
  async function requireView(slug: string, permission: P = opts.viewPermission) {
    const ctx = await getTenantContext(slug);
    if (!ctx.impersonation && !opts.can(ctx.role, permission, ctx.membership?.permissions ?? [])) throw new ActionError('Your role cannot see this.');
    return ctx;
  }

  /** For server actions that change settings: owner or admin. */
  function requireSettingsAccess(slug: string) {
    return requirePermission(slug, opts.settingsPermission);
  }

  /** For server actions that need one of these roles (owner and admin always pass). */
  async function requireRole(slug: string, roles: readonly Role[]) {
    const ctx = await getTenantContext(slug);
    assertWritable(ctx);
    if (!['owner', 'admin', ...roles].includes(ctx.role)) throw new ActionError('Your role cannot do this. Ask an admin.');
    return { ...ctx, actor: await actorFor(ctx) };
  }

  /** Platform console pages and actions. Everyone else gets a 404. */
  async function requirePlatformAdmin() {
    const session = await getSession();
    if (!session) redirect('/sign-in?next=/console');
    if (!(await isPlatformAdmin(db, session.user.id))) notFound();
    return { user: session.user, sessionToken: session.session.token, ip: await clientIp() };
  }

  return {
    getSession, requireUser, getIsPlatformAdmin, forgetNoAccess, getTenantContext, clientIp, clientKey,
    assertWritable, requirePermission, requireView, requireSettingsAccess, requireRole, requirePlatformAdmin,
  };
}
