import 'server-only';
import { createAppContext } from '@rental/auth/context';
import { canProperty, PROPERTY_SETTINGS_ROLES, type PropertyPermission } from '@rental/property';
import { auth } from './auth';
import { db } from './db';

export { ActionError } from '@rental/auth/context';

/** The shared session and workspace rules with the property permissions. */
export const {
  getSession, requireUser, getIsPlatformAdmin, forgetNoAccess, getTenantContext, clientIp, clientKey,
  assertWritable, requirePermission, requireView, requireSettingsAccess, requireRole, requirePlatformAdmin,
} = createAppContext({
  auth,
  db,
  can: (role, p: PropertyPermission, extra) => canProperty(role, p, extra),
  settingsRoles: PROPERTY_SETTINGS_ROLES,
  viewPermission: 'property.view',
  settingsPermission: 'settings.manage',
});

export type TenantContext = Awaited<ReturnType<typeof getTenantContext>>;
