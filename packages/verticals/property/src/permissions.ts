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

/** The roles a property workspace uses (the kernel's events-only roles sales, coach and crew are never offered here). */
export const PROPERTY_ROLES = ['owner', 'admin', 'manager', 'accountant', 'viewer'] as const satisfies readonly Role[];
export type PropertyRole = (typeof PROPERTY_ROLES)[number];
/** Who can be invited: everyone but owner (an owner makes another owner from the member's row). */
export const PROPERTY_INVITABLE_ROLES = ['admin', 'manager', 'accountant', 'viewer'] as const satisfies readonly PropertyRole[];

export const PROPERTY_ROLE_LABELS: Record<PropertyRole, { label: string; description: string }> = {
  owner: { label: 'Owner', description: 'Everything, including billing, settings and other owners.' },
  admin: { label: 'Admin', description: 'Everything but changing owners: settings, the team and approving money going out.' },
  manager: { label: 'Manager', description: 'Runs the homes: owners, tenants, leases, rent, repairs and forms. Cannot approve payouts or change settings.' },
  accountant: { label: 'Accountant', description: 'Sees everything and records money in and out. Cannot manage homes, leases or settings.' },
  viewer: { label: 'Viewer', description: 'Can look at everything. Cannot change anything.' },
};

export const PROPERTY_ROLE_TONE: Record<PropertyRole, 'owner' | 'info' | 'violet' | 'teal' | 'neutral'> = {
  owner: 'owner', admin: 'info', manager: 'violet', accountant: 'teal', viewer: 'neutral',
};

export const PROPERTY_PERMISSION_LABELS: Record<PropertyPermission, string> = {
  'property.view': 'See homes, owners, tenants, money and reports',
  'property.manage': 'Add and change homes, owners, tenants, leases, repairs and forms',
  'property.money': 'Record rent, payments, bills and bank matches',
  'property.approve': 'Approve owner payouts and money going out',
  'settings.manage': 'Change settings and manage the team',
};

/** The role-by-permission table shown on the Team screen. */
export const PROPERTY_PERMISSION_MATRIX = PROPERTY_PERMISSIONS.map((key) => ({ key, label: PROPERTY_PERMISSION_LABELS[key], roles: MATRIX[key] }));

export const isPropertyRole = (r: string): r is PropertyRole => (PROPERTY_ROLES as readonly string[]).includes(r);
