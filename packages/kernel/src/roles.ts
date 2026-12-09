/** Roles a member can hold in a workspace (memberships.role); every product uses the same set. */
export const ROLES = ['owner', 'admin', 'manager', 'sales', 'coach', 'crew', 'accountant', 'viewer'] as const;
export type Role = (typeof ROLES)[number];
