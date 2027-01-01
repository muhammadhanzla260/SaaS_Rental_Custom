import { describe, expect, it } from 'vitest';
import { ROLES } from '@rental/kernel';
import { canProperty, isPropertyRole, PROPERTY_INVITABLE_ROLES, PROPERTY_PERMISSION_MATRIX, PROPERTY_PERMISSIONS, PROPERTY_ROLE_LABELS, PROPERTY_ROLES } from './permissions';

describe('property team roles', () => {
  it('are kernel roles, and never the events-only ones', () => {
    for (const r of PROPERTY_ROLES) expect(ROLES).toContain(r);
    for (const r of ['sales', 'coach', 'crew']) expect(isPropertyRole(r)).toBe(false);
  });
  it('never invite an owner', () => {
    expect(PROPERTY_INVITABLE_ROLES).not.toContain('owner' as never);
    expect([...PROPERTY_INVITABLE_ROLES].sort()).toEqual(['accountant', 'admin', 'manager', 'viewer']);
  });
  it('label every role', () => {
    for (const r of PROPERTY_ROLES) expect(PROPERTY_ROLE_LABELS[r].label.length).toBeGreaterThan(0);
  });
  it('show the same table the server enforces', () => {
    expect(PROPERTY_PERMISSION_MATRIX.map((r) => r.key)).toEqual([...PROPERTY_PERMISSIONS]);
    for (const row of PROPERTY_PERMISSION_MATRIX) for (const r of PROPERTY_ROLES) expect(row.roles.includes(r)).toBe(canProperty(r, row.key));
  });
  it('let only owners and admins manage the team', () => {
    expect(PROPERTY_ROLES.filter((r) => canProperty(r, 'settings.manage'))).toEqual(['owner', 'admin']);
  });
});
