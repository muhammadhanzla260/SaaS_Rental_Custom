import 'server-only';
import { createAppContext } from '@rental/auth/context';
import { can, FIELD_ROLES, parsePreferences, SETTINGS_ROLES, type Permission } from '@rental/core';
import { LOCATION_SCOPED_ROLES, type Role } from '@rental/kernel';
import { memberLocationIds } from '@rental/platform';
import { auth } from './auth';
import { db } from './db';
import { sessionKeyOf } from './activity';
import { setRequestLocations, setRequestWho } from './scope';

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
    return { prefs: parsePreferences(tenant.settings) };
  },
});

export type TenantContext = Awaited<ReturnType<typeof getTenantContext>>;

export const CAN_SELL: readonly Role[] = ['manager', 'sales'];
export const CAN_EDIT_CATALOG: readonly Role[] = ['manager'];
