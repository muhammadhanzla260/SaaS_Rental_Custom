import type { Role } from '@rental/kernel';

/** Property permissions: the matrix the property screens were built on (property worktree, core permissions). */
export const PROPERTY_PERMISSIONS = ['property.view', 'property.manage', 'property.money', 'property.approve', 'settings.manage'] as const;
export type PropertyPermission = (typeof PROPERTY_PERMISSIONS)[number];

const MATRIX: Record<PropertyPermission, readonly Role[]> = {
  'property.view': ['owner', 'admin', 'manager', 'accountant', 'viewer'],
  'property.manage': ['owner', 'admin', 'manager'],
  'property.money': ['owner', 'admin', 'manager', 'accountant'],
  // Releasing client money is the broker's call.
  'property.approve': ['owner', 'admin'],
  'settings.manage': ['owner', 'admin'],
};

export const PROPERTY_SETTINGS_ROLES: readonly Role[] = MATRIX['settings.manage'];
/** Extra grants an owner may give a member on top of the role: none for property (money and approvals follow the role). */
export const PROPERTY_GRANTABLE: readonly PropertyPermission[] = [];

export function canProperty(role: Role, permission: PropertyPermission, extra: readonly string[] = []): boolean {
  return MATRIX[permission].includes(role) || ((PROPERTY_GRANTABLE as readonly string[]).includes(permission) && extra.includes(permission));
}
