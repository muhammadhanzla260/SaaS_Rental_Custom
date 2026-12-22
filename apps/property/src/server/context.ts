import 'server-only';
import { createAppContext } from '@rental/auth/context';
import { ActionError } from '@rental/auth/context';
import { canProperty, parseUse, PROPERTY_SETTINGS_ROLES, type PropertyPermission, USE_REQUIRED } from '@rental/property';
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

/** Residential or commercial, chosen on the form: never assumed (it decides which forms are asked for). */
export function chosenUse(f: FormData) {
  const use = parseUse(String(f.get('use') ?? '').trim());
  if (!use) throw new ActionError(USE_REQUIRED);
  return use;
}
