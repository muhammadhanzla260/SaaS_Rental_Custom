import 'server-only';
import { safeNextPath } from '@rental/kernel';
import { isPlatformAdmin, listUserTenants } from '@rental/platform';
import { portalsOf } from '@rental/property/server';
import { db } from './db';

/**
 * Where a signed-in person lands: the asked page, their workspace, their tenant or owner portal (a tenant
 * or owner has no staff workspace, and never sees the sign-up form: QA DR-13), else creating a workspace.
 */
export async function landingFor(userId: string, next?: string | null): Promise<string> {
  const safe = safeNextPath(next);
  if (safe) return safe;
  const [admin, orgs] = await Promise.all([isPlatformAdmin(db, userId), listUserTenants(db, userId)]);
  if (orgs.length >= 1) return `/${orgs[0]!.slug}`;
  const portals = await portalsOf(db, userId);
  if (portals.length > 0) {
    const p = portals.find((x) => x.kind === 'tenant') ?? portals[0]!;
    return `/${p.kind}/${p.slug}`;
  }
  return admin ? '/' : '/register';
}
