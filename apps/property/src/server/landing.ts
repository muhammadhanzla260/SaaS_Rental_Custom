import 'server-only';
import { safeNextPath } from '@rental/kernel';
import { isPlatformAdmin, listUserTenants } from '@rental/platform';
import { db } from './db';

/** Where a signed-in person lands: the asked page, their one workspace, or creating one. */
export async function landingFor(userId: string, next?: string | null): Promise<string> {
  const safe = safeNextPath(next);
  if (safe) return safe;
  const [admin, orgs] = await Promise.all([isPlatformAdmin(db, userId), listUserTenants(db, userId)]);
  if (orgs.length >= 1) return `/${orgs[0]!.slug}`;
  return admin ? '/' : '/register';
}
