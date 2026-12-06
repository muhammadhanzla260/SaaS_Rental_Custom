import 'server-only';
import { safeNextPath } from '@rental/core';
import { isPlatformAdmin, listUserTenants } from '@rental/db';
import { portalsOf } from '@rental/property/server';
import { db } from './db';

/**
 * Where a signed-in person lands (design 03 · Sign in "Routing"):
 * platform owner → console; one org → its home (or its setup, for an owner/admin
 * who has not finished onboarding); several → the org picker; none → their tenant or owner portal if
 * they have one, else register.
 */
export async function landingFor(userId: string, next?: string | null): Promise<string> {
  // Only a path on this site: `/\evil.example` or `//evil.example` would send people elsewhere.
  const safe = safeNextPath(next);
  if (safe) return safe;
  const [admin, orgs] = await Promise.all([isPlatformAdmin(db, userId), listUserTenants(db, userId)]);
  if (admin) return '/console';
  if (orgs.length === 1) {
    const o = orgs[0]!;
    return !o.onboarded && (o.role === 'owner' || o.role === 'admin') ? `/onboarding/${o.slug}` : `/${o.slug}`;
  }
  if (orgs.length > 1) return '/orgs';
  // A tenant or owner has no staff workspace: their portal, never the sign-up form (QA DR-13).
  const portals = await portalsOf(db, userId);
  if (portals.length > 0) {
    const p = portals.find((x) => x.kind === 'tenant') ?? portals[0]!;
    return `/${p.kind}/${p.slug}`;
  }
  return '/register';
}
