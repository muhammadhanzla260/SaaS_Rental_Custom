import type { Role } from '@rental/kernel';

/**
 * Property permissions. The full matrix arrives with the property screens (S2-06); until then owners
 * and admins manage everything and every member can view.
 */
export const PROPERTY_PERMISSIONS = ['property.view', 'property.manage', 'settings.manage'] as const;
export type PropertyPermission = (typeof PROPERTY_PERMISSIONS)[number];

const MATRIX: Record<PropertyPermission, readonly Role[]> = {
  'property.view': ['owner', 'admin', 'manager', 'sales', 'coach', 'crew', 'accountant', 'viewer'],
  'property.manage': ['owner', 'admin', 'manager'],
  'settings.manage': ['owner', 'admin'],
};

export const PROPERTY_SETTINGS_ROLES: readonly Role[] = ['owner', 'admin'];
/** Extra grants an owner may give a member on top of the role. */
export const PROPERTY_GRANTABLE: readonly PropertyPermission[] = ['property.manage'];

export function canProperty(role: Role, permission: PropertyPermission, extra: readonly string[] = []): boolean {
  return MATRIX[permission].includes(role) || ((PROPERTY_GRANTABLE as readonly string[]).includes(permission) && extra.includes(permission));
}
