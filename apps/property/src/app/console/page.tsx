import { listConsoleOrgs } from '@rental/platform';
import { requirePlatformAdmin } from '@/server/context';
import { db } from '@/server/db';
import { PropertyOrgsConsole } from './orgs-console';

export const metadata = { title: 'Organizations' };

/** Every property management workspace in the property database: support sessions, edit, suspend, close, and a way into its logs. */
export default async function ConsolePage() {
  const { user } = await requirePlatformAdmin();
  const orgs = await listConsoleOrgs(db, user.id);
  return (
    <PropertyOrgsConsole
      orgs={orgs.map((o) => ({
        id: o.id, slug: o.slug, name: o.name, status: o.status, plan: o.plan, createdAt: o.createdAt.toISOString(), brandColor: o.brandColor,
        timezone: o.timezone, country: o.country, closedAt: o.closedAt?.toISOString() ?? null, ownerName: o.ownerName, ownerEmail: o.ownerEmail,
        ownerPending: o.ownerPending, users: o.users,
      }))}
    />
  );
}
