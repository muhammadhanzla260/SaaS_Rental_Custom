import 'server-only';
import { createAppContext } from '@rental/auth/context';
import { can, FIELD_ROLES, parsePreferences, SETTINGS_ROLES, type Permission } from '@rental/core';
import { LOCATION_SCOPED_ROLES, type Role } from '@rental/kernel';
import { memberLocationIds } from '@rental/platform';
import { auth } from './auth';
import { db } from './db';
import { sessionKeyOf } from './activity';
import { setRequestLocations, setRequestWho } from './scope';
import { supportCoachOf, type SupportCoach } from './support-coach';

export { ActionError } from '@rental/auth/context';

/** The shared session and workspace rules, plus what only the events app adds (location limits, activity log, preferences). */
export const {
  getSession, requireUser, getIsPlatformAdmin, forgetNoAccess, getTenantContext, clientIp, clientKey,
  assertWritable, requirePermission, requireView, requireSettingsAccess, requireRole, requirePlatformAdmin,
} = createAppContext({
  auth,
  db,
  can: (role, p: Permission, extra) => can(role, p, extra),
  settingsRoles: SETTINGS_ROLES,
  viewPermission: 'orders.view',
  settingsPermission: 'settings.manage',
  extend: async (base, session) => {
    const { tenant, membership, role, impersonation } = base;
    // Who is acting where, for the platform activity log (run() writes it after the action).
    setRequestWho({ tenantId: tenant.id, userId: base.user.id, sessionKey: sessionKeyOf(session.session.token) ?? '', support: !!impersonation });
    // A Manager or Sales member limited to some locations sees only those (row-level security does it).
    // Coach and crew are limited by their assignments instead.
    if (membership && LOCATION_SCOPED_ROLES.includes(role) && !FIELD_ROLES.includes(role)) {
      setRequestLocations(await memberLocationIds(db, tenant.id, membership));
    }
    // A support session in the coach portal works as the coach it picked (see support-coach.ts).
    const supportCoach: SupportCoach | null = impersonation ? await supportCoachOf(tenant.id, impersonation.id) : null;
    return { prefs: parsePreferences(tenant.settings), supportCoach };
  },
});

export type TenantContext = Awaited<ReturnType<typeof getTenantContext>>;

/**
 * Whose coach portal this is: the signed-in coach, or the coach a support session picked. Null for a
 * support session that has not picked one yet (the portal then shows the picker).
 */
export function portalPerson(ctx: TenantContext): { id: string; name: string; email: string; image: string | null; role: Role; vehicle: string | null; title: string | null } | null {
  if (ctx.impersonation) {
    const c = ctx.supportCoach;
    return c ? { id: c.id, name: c.name, email: c.email, image: c.image, role: c.role, vehicle: c.vehicle, title: null } : null;
  }
  return { id: ctx.user.id, name: ctx.user.name, email: ctx.user.email, image: ctx.user.image ?? null, role: ctx.role, vehicle: ctx.membership?.vehicle ?? null, title: ctx.membership?.title ?? null };
}

export const CAN_SELL: readonly Role[] = ['manager', 'sales'];
export const CAN_EDIT_CATALOG: readonly Role[] = ['manager'];
